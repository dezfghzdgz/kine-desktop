// Zvuk hry přímo z Windows (WASAPI loopback, stejně jako OBS) - náhradní
// cesta, když loopback v Chromiu nejde otevřít. Typicky virtuální zařízení
// ovladačů headsetů (Logitech G HUB, Razer Synapse - prostorový zvuk 7.1),
// Oculus / Meta Quest, Steam Streaming: Chromium se je pokusí otevřít ve
// formátu stereo a Windows to odmítne ("Could not start audio source").
// Tady se výchozí výstup otevře v jeho vlastním formátu (mix format - ten
// jde vždycky), zvuk se převede na stereo float32 a pošle binárně na stdout.
//
// Překládá ho PowerShell (Add-Type) při spuštění - proto jen C# 5 (Windows
// PowerShell 5.1 překládá kompilátorem z .NET Frameworku): žádné $"",
// ?. ani => u členů. Test: tests/loopback.test.mjs (mcs -langversion:5).
//
// Protokol (stdout, little endian):
//   "KLB1"                                 hned po startu (appka podle toho pozná začátek)
//   'F' u32 délka, u32 vzorkovací frekvence, u16 kanálů zdroje, u16 0,
//       u32 maska kanálů, UTF-8 id zařízení         formát (i po znovuotevření zařízení)
//   'A' u32 délka, float32 L,R,L,R...                zvuk (stereo, prokládaně)
//   'E' u32 délka, UTF-8 text                         chyba (pak konec)
// Konec: appka zavře stdin (nebo skončí) -> pomocník skončí.
//
// Režim "chat" (proměnná KINE_LOOPBACK_MODE=chat): hlasový chat (Discord,
// TeamSpeak...), který hraje do JINÉHO výstupu než výchozí - třeba Discord
// nastavený na sluchátka, nebo spuštěný dřív, než se přepnul výchozí výstup
// (Discord se za výchozím výstupem nepřepíná). Pomocník projde zvukové
// relace (WASAPI sessions) všech aktivních výstupů, najde výstup s relací
// procesu chatu a nahrává jeho loopback. Když chat hraje do výchozího
// výstupu (ten už nahrává Chromium), nenahrává nic - formát 'F' má pak
// prázdné id zařízení. Každé 2 s se dívá znovu. KINE_LOOPBACK_EXCLUDE = výstup,
// který nahrává zvuk hry (hráč si ho vybral) - ten se přeskočí místo výchozího.
//
// Vybraný výstup (KINE_LOOPBACK_DEVICE=id zařízení): zvuk hry z konkrétního
// výstupu (sluchátka), ne z výchozího. Když vybraný výstup není (vypnutá
// bezdrátová sluchátka), nahrává se výchozí výstup a formát 'F' nese jeho id;
// jakmile se vybraný vrátí, přepne se zpátky.
//
// Seznam výstupů (KINE_LOOPBACK_MODE=list): zpráva 'L' s JSON polem
// [{"id","name","default"}] aktivních výstupů a konec.

using System;
using System.IO;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace KineLoopback
{
    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    internal class MMDeviceEnumeratorCom
    {
    }

    [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IMMDeviceEnumerator
    {
        [PreserveSig] int EnumAudioEndpoints(int dataFlow, int stateMask, out IMMDeviceCollection devices);
        [PreserveSig] int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice endpoint);
        [PreserveSig] int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string id, out IMMDevice device);
        [PreserveSig] int RegisterEndpointNotificationCallback(IntPtr client);
        [PreserveSig] int UnregisterEndpointNotificationCallback(IntPtr client);
    }

    [Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IMMDeviceCollection
    {
        [PreserveSig] int GetCount(out uint count);
        [PreserveSig] int Item(uint index, out IMMDevice device);
    }

    // Zvukové relace výstupu (kdo do něj hraje). IAudioSessionManager2 dědí
    // z IAudioSessionManager - v C# se metody předka musí vypsat znovu (pořadí = tabulka COM).
    [Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IAudioSessionManager2
    {
        [PreserveSig] int GetAudioSessionControl(IntPtr sessionGuid, int streamFlags, out IntPtr sessionControl);
        [PreserveSig] int GetSimpleAudioVolume(IntPtr sessionGuid, int streamFlags, out IntPtr audioVolume);
        [PreserveSig] int GetSessionEnumerator(out IAudioSessionEnumerator sessionEnum);
        [PreserveSig] int RegisterSessionNotification(IntPtr sessionNotification);
        [PreserveSig] int UnregisterSessionNotification(IntPtr sessionNotification);
        [PreserveSig] int RegisterDuckNotification([MarshalAs(UnmanagedType.LPWStr)] string sessionId, IntPtr duckNotification);
        [PreserveSig] int UnregisterDuckNotification(IntPtr duckNotification);
    }

    [Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IAudioSessionEnumerator
    {
        [PreserveSig] int GetCount(out int count);
        [PreserveSig] int GetSession(int index, out IAudioSessionControl2 session);
    }

    // IAudioSessionControl2 = IAudioSessionControl + 5 metod (předek znovu vypsaný).
    [Guid("bfb7ff88-7239-4fc9-8fa2-07c950be9c6d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IAudioSessionControl2
    {
        [PreserveSig] int GetState(out int state);
        [PreserveSig] int GetDisplayName(out IntPtr name);
        [PreserveSig] int SetDisplayName(IntPtr name, IntPtr eventContext);
        [PreserveSig] int GetIconPath(out IntPtr path);
        [PreserveSig] int SetIconPath(IntPtr path, IntPtr eventContext);
        [PreserveSig] int GetGroupingParam(out Guid groupingParam);
        [PreserveSig] int SetGroupingParam(IntPtr groupingParam, IntPtr eventContext);
        [PreserveSig] int RegisterAudioSessionNotification(IntPtr client);
        [PreserveSig] int UnregisterAudioSessionNotification(IntPtr client);
        [PreserveSig] int GetSessionIdentifier(out IntPtr id);
        [PreserveSig] int GetSessionInstanceIdentifier(out IntPtr id);
        [PreserveSig] int GetProcessId(out uint processId);
        [PreserveSig] int IsSystemSoundsSession();
        [PreserveSig] int SetDuckingPreference(int optOut);
    }

    [Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IMMDevice
    {
        [PreserveSig] int Activate(ref Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object instance);
        [PreserveSig] int OpenPropertyStore(int access, out IPropertyStore properties);
        [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
        [PreserveSig] int GetState(out int state);
    }

    [StructLayout(LayoutKind.Sequential)]
    internal struct PropertyKey
    {
        public Guid fmtid;
        public int pid;
    }

    // PROPVARIANT: vt + 3 rezervované + data (ukazatel); na x64 24 bajtů, na x86 16.
    [StructLayout(LayoutKind.Sequential)]
    internal struct PropVariant
    {
        public ushort vt;
        public ushort r1;
        public ushort r2;
        public ushort r3;
        public IntPtr p;
        public IntPtr p2;
    }

    [Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IPropertyStore
    {
        [PreserveSig] int GetCount(out uint count);
        [PreserveSig] int GetAt(uint index, out PropertyKey key);
        [PreserveSig] int GetValue(ref PropertyKey key, out PropVariant value);
        [PreserveSig] int SetValue(ref PropertyKey key, ref PropVariant value);
        [PreserveSig] int Commit();
    }

    [Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IAudioClient
    {
        [PreserveSig] int Initialize(int shareMode, int streamFlags, long bufferDuration, long periodicity, IntPtr format, IntPtr audioSessionGuid);
        [PreserveSig] int GetBufferSize(out uint bufferSize);
        [PreserveSig] int GetStreamLatency(out long latency);
        [PreserveSig] int GetCurrentPadding(out uint padding);
        [PreserveSig] int IsFormatSupported(int shareMode, IntPtr format, out IntPtr closestMatch);
        [PreserveSig] int GetMixFormat(out IntPtr deviceFormat);
        [PreserveSig] int GetDevicePeriod(out long defaultPeriod, out long minimumPeriod);
        [PreserveSig] int Start();
        [PreserveSig] int Stop();
        [PreserveSig] int Reset();
        [PreserveSig] int SetEventHandle(IntPtr eventHandle);
        [PreserveSig] int GetService(ref Guid interfaceId, [MarshalAs(UnmanagedType.IUnknown)] out object service);
    }

    [Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IAudioCaptureClient
    {
        [PreserveSig] int GetBuffer(out IntPtr data, out uint numFramesToRead, out uint flags, out ulong devicePosition, out ulong qpcPosition);
        [PreserveSig] int ReleaseBuffer(uint numFramesRead);
        [PreserveSig] int GetNextPacketSize(out uint numFramesInNextPacket);
    }

    // ---- zvuk jednoho programu (Windows 10 2004+): hlasový chat zvlášť, hra bez něj ----
    [ComImport, Guid("72A22D78-CDE4-431D-B8CC-843A71199B6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IActivateAudioInterfaceAsyncOperation
    {
        [PreserveSig] int GetActivateResult(out int activateResult, [MarshalAs(UnmanagedType.IUnknown)] out object activatedInterface);
    }

    [ComImport, Guid("41D949AB-9862-444A-80F6-C261334DA5EB"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IActivateAudioInterfaceCompletionHandler
    {
        [PreserveSig] int ActivateCompleted(IActivateAudioInterfaceAsyncOperation activateOperation);
    }

    [ComImport, Guid("94ea2b94-e9cc-49e0-c0ff-ee64ca8f5b90"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IAgileObject { }

    internal class ActivateHandler : IActivateAudioInterfaceCompletionHandler, IAgileObject
    {
        public readonly ManualResetEvent Done = new ManualResetEvent(false);
        public int Result = -1;
        public object Client;
        public int ActivateCompleted(IActivateAudioInterfaceAsyncOperation op)
        {
            try
            {
                int hr;
                object o;
                int call = op.GetActivateResult(out hr, out o);
                Result = call != 0 ? call : hr;
                Client = o;
            }
            catch (Exception e)
            {
                Result = Marshal.GetHRForException(e);
            }
            Done.Set();
            return 0;
        }
    }

    /// <summary>
    /// Zvuk jednoho programu a jeho potomků (include), nebo všeho kromě něj - "process loopback".
    /// Ověřeno zkušebním skriptem na Windows 11: Discord zvlášť a zbytek bez něj.
    /// </summary>
    internal static class ProcessAudio
    {
        [DllImport("Mmdevapi.dll", ExactSpelling = true)]
        static extern int ActivateAudioInterfaceAsync([MarshalAs(UnmanagedType.LPWStr)] string deviceInterfacePath, ref Guid riid, IntPtr activationParams, IActivateAudioInterfaceCompletionHandler completionHandler, out IActivateAudioInterfaceAsyncOperation activationOperation);

        internal static IAudioClient Activate(int pid, bool include)
        {
            IntPtr pParams = IntPtr.Zero, pVariant = IntPtr.Zero;
            try
            {
                // AUDIOCLIENT_ACTIVATION_PARAMS: typ 1 = zvuk procesu, pid, režim 0 = jen strom procesu / 1 = všechno kromě něj.
                pParams = Marshal.AllocHGlobal(12);
                Marshal.WriteInt32(pParams, 0, 1);
                Marshal.WriteInt32(pParams, 4, pid);
                Marshal.WriteInt32(pParams, 8, include ? 0 : 1);
                // PROPVARIANT typu VT_BLOB (65): velikost a ukazatel na parametry.
                pVariant = Marshal.AllocHGlobal(24);
                for (int i = 0; i < 24; i++) Marshal.WriteByte(pVariant, i, 0);
                Marshal.WriteInt16(pVariant, 0, 65);
                Marshal.WriteInt32(pVariant, 8, 12);
                Marshal.WriteIntPtr(pVariant, 8 + IntPtr.Size, pParams);
                Guid iid = new Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2");
                ActivateHandler handler = new ActivateHandler();
                IActivateAudioInterfaceAsyncOperation op;
                int hr = ActivateAudioInterfaceAsync("VAD\\Process_Loopback", ref iid, pVariant, handler, out op);
                if (hr != 0) throw new COMException("ActivateAudioInterfaceAsync", hr);
                if (!handler.Done.WaitOne(8000)) throw new TimeoutException("process loopback activation");
                if (handler.Result != 0 || handler.Client == null) throw new COMException("process loopback activation", handler.Result);
                return (IAudioClient)handler.Client;
            }
            finally
            {
                if (pVariant != IntPtr.Zero) Marshal.FreeHGlobal(pVariant);
                if (pParams != IntPtr.Zero) Marshal.FreeHGlobal(pParams);
            }
        }

        /// <summary>WAVEFORMATEX: PCM 16 bitů, stereo, 48 kHz (zvuk procesu se bere ve formátu, který si řekneme). Uvolnit FreeCoTaskMem.</summary>
        internal static IntPtr Format()
        {
            IntPtr p = Marshal.AllocCoTaskMem(18);
            Marshal.WriteInt16(p, 0, 1);
            Marshal.WriteInt16(p, 2, 2);
            Marshal.WriteInt32(p, 4, 48000);
            Marshal.WriteInt32(p, 8, 192000);
            Marshal.WriteInt16(p, 12, 4);
            Marshal.WriteInt16(p, 14, 16);
            Marshal.WriteInt16(p, 16, 0);
            return p;
        }
    }

    /// <summary>Formát zvuku zařízení (WAVEFORMATEX / WAVEFORMATEXTENSIBLE).</summary>
    public class WaveFormat
    {
        public int SampleRate;
        public int Channels;
        public int BitsPerSample;
        public int BlockAlign;
        public bool IsFloat;
        /// <summary>Maska reproduktorů (SPEAKER_FRONT_LEFT = 1...); 0 = neuvedená.</summary>
        public uint ChannelMask;

        static readonly Guid SubtypePcm = new Guid("00000001-0000-0010-8000-00aa00389b71");
        static readonly Guid SubtypeFloat = new Guid("00000003-0000-0010-8000-00aa00389b71");

        /// <summary>Formát z bajtů WAVEFORMATEX(TENSIBLE) - zvlášť kvůli testu bez Windows.</summary>
        public static WaveFormat Parse(byte[] raw)
        {
            WaveFormat f = new WaveFormat();
            int tag = BitConverter.ToUInt16(raw, 0);
            f.Channels = BitConverter.ToUInt16(raw, 2);
            f.SampleRate = (int)BitConverter.ToUInt32(raw, 4);
            f.BlockAlign = BitConverter.ToUInt16(raw, 12);
            f.BitsPerSample = BitConverter.ToUInt16(raw, 14);
            f.IsFloat = tag == 3;
            if (tag == 0xFFFE && raw.Length >= 40)
            {
                f.ChannelMask = BitConverter.ToUInt32(raw, 20);
                byte[] g = new byte[16];
                Array.Copy(raw, 24, g, 0, 16);
                Guid sub = new Guid(g);
                if (sub == SubtypeFloat) f.IsFloat = true;
                else if (sub != SubtypePcm) throw new NotSupportedException("format " + sub);
            }
            else if (tag != 1 && tag != 3)
            {
                throw new NotSupportedException("format tag " + tag);
            }
            if (f.Channels < 1 || f.Channels > 32 || f.SampleRate < 8000 || f.SampleRate > 768000) throw new NotSupportedException("channels " + f.Channels + " rate " + f.SampleRate);
            if (f.IsFloat ? f.BitsPerSample != 32 : (f.BitsPerSample != 16 && f.BitsPerSample != 24 && f.BitsPerSample != 32)) throw new NotSupportedException("bits " + f.BitsPerSample);
            if (f.BlockAlign != f.Channels * f.BitsPerSample / 8) throw new NotSupportedException("block align " + f.BlockAlign);
            return f;
        }

        public static WaveFormat FromPointer(IntPtr p)
        {
            int cbSize = Marshal.ReadInt16(p, 16) & 0xFFFF;
            int tag = Marshal.ReadInt16(p, 0) & 0xFFFF;
            int size = 18 + (tag == 0xFFFE ? Math.Min(cbSize, 22) : 0);
            byte[] raw = new byte[Math.Max(size, 18)];
            Marshal.Copy(p, raw, 0, raw.Length);
            return Parse(raw);
        }
    }

    /// <summary>Převod libovolného počtu kanálů na stereo (jako Web Audio: LFE pryč, střed a zadní do stran).</summary>
    public class Downmix
    {
        public readonly float[] Left;
        public readonly float[] Right;
        readonly int channels;
        readonly int bits;
        readonly bool isFloat;

        public Downmix(WaveFormat f)
        {
            channels = f.Channels;
            bits = f.BitsPerSample;
            isFloat = f.IsFloat;
            Left = new float[channels];
            Right = new float[channels];
            uint mask = f.ChannelMask != 0 ? f.ChannelMask : DefaultMask(channels);
            int c = 0;
            for (int bit = 0; bit < 32 && c < channels; bit++)
            {
                uint speaker = 1u << bit;
                if ((mask & speaker) == 0) continue;
                Weights(speaker, out Left[c], out Right[c]);
                c++;
            }
            // Kanály navíc (maska je kratší než počet kanálů): napůl do obou stran.
            for (; c < channels; c++)
            {
                Left[c] = 0.5f;
                Right[c] = 0.5f;
            }
            if (channels == 1)
            {
                Left[0] = 1f;
                Right[0] = 1f;
            }
        }

        public static uint DefaultMask(int channels)
        {
            switch (channels)
            {
                case 1: return 0x4;      // střed (mono)
                case 2: return 0x3;      // L R
                case 3: return 0x7;      // L R C
                case 4: return 0x33;     // L R + zadní
                case 5: return 0x37;     // L R C + zadní
                case 6: return 0x3F;     // 5.1
                case 7: return 0x13F;    // 6.1
                case 8: return 0x63F;    // 7.1 (zadní + boční)
                default: return 0x3;
            }
        }

        static void Weights(uint speaker, out float l, out float r)
        {
            const float h = 0.70710677f;
            switch (speaker)
            {
                case 0x1: l = 1f; r = 0f; return;         // přední levý
                case 0x2: l = 0f; r = 1f; return;         // přední pravý
                case 0x4: l = h; r = h; return;           // střed
                case 0x8: l = 0f; r = 0f; return;         // LFE (basy navíc) - jako Chromium / Web Audio vynechat
                case 0x10: l = h; r = 0f; return;         // zadní levý
                case 0x20: l = 0f; r = h; return;         // zadní pravý
                case 0x40: l = 0.9238795f; r = 0.38268343f; return; // přední levý střední
                case 0x80: l = 0.38268343f; r = 0.9238795f; return; // přední pravý střední
                case 0x100: l = 0.5f; r = 0.5f; return;   // zadní střed
                case 0x200: l = h; r = 0f; return;        // boční levý
                case 0x400: l = 0f; r = h; return;        // boční pravý
                default: l = 0.5f; r = 0.5f; return;      // horní a ostatní
            }
        }

        /// <summary>Vzorek jako float -1..1 (bajty jednoho vzorku na pozici).</summary>
        float Sample(byte[] data, int offset)
        {
            if (isFloat) return BitConverter.ToSingle(data, offset);
            if (bits == 16) return BitConverter.ToInt16(data, offset) / 32768f;
            if (bits == 24) return ((data[offset] << 8 | data[offset + 1] << 16 | data[offset + 2] << 24) >> 8) / 8388608f;
            return BitConverter.ToInt32(data, offset) / 2147483648f;
        }

        /// <summary>Převede `frames` snímků ze zdroje (bajty v jeho formátu) do `output` (L,R,L,R...) od `outOffset`.</summary>
        public void Convert(byte[] data, int frames, float[] output, int outOffset)
        {
            int bytes = bits / 8;
            int pos = 0;
            for (int i = 0; i < frames; i++)
            {
                float l = 0f, r = 0f;
                for (int c = 0; c < channels; c++)
                {
                    float s = Sample(data, pos);
                    pos += bytes;
                    l += s * Left[c];
                    r += s * Right[c];
                }
                // Součet kanálů může přetéct - ořezat (jinak by v nahrávce praskalo).
                output[outOffset++] = l > 1f ? 1f : (l < -1f ? -1f : l);
                output[outOffset++] = r > 1f ? 1f : (r < -1f ? -1f : r);
            }
        }
    }

    /// <summary>Hlasové chaty, které se hledají ve zvukových relacích (jméno procesu bez .exe).</summary>
    public static class ChatApps
    {
        static readonly string[] Names = new string[]
        {
            "discord", "discordptb", "discordcanary", "discorddevelopment",
            "teamspeak", "ts3client_win64", "ts3client_win32",
            "mumble", "skype", "ms-teams", "teams", "guilded", "zoom", "whatsapp", "telegram", "signal", "element", "revolt"
        };

        /// <summary>Je proces hlasový chat? (jméno jako z Process.ProcessName, i s .exe)</summary>
        public static bool IsChat(string processName)
        {
            if (string.IsNullOrEmpty(processName)) return false;
            string n = processName.Trim().ToLowerInvariant();
            if (n.EndsWith(".exe")) n = n.Substring(0, n.Length - 4);
            for (int i = 0; i < Names.Length; i++)
            {
                if (n == Names[i]) return true;
            }
            return false;
        }

        /// <summary>
        /// Hlavní proces běžícího hlasového chatu (0 = žádný): z procesů se jménem chatu ten, který
        /// startoval první (ostatní jsou jeho potomci - Discord jich má několik). Přednost má Discord.
        /// </summary>
        public static int RootPid()
        {
            int best = 0;
            DateTime bestStart = DateTime.MaxValue;
            bool bestDiscord = false;
            Process[] all;
            try { all = Process.GetProcesses(); } catch (Exception) { return 0; }
            for (int i = 0; i < all.Length; i++)
            {
                Process p = all[i];
                try
                {
                    string name = p.ProcessName;
                    if (!IsChat(name)) continue;
                    bool discord = name.ToLowerInvariant().StartsWith("discord");
                    DateTime start;
                    try { start = p.StartTime; } catch (Exception) { start = DateTime.MaxValue.AddSeconds(-1); }
                    if (best == 0 || (discord && !bestDiscord) || (discord == bestDiscord && start < bestStart))
                    {
                        best = p.Id;
                        bestStart = start;
                        bestDiscord = discord;
                    }
                }
                catch (Exception) { }
                finally { p.Dispose(); }
            }
            return best;
        }

        /// <summary>
        /// Výstup, do kterého hraje hlasový chat, když to NENÍ výchozí výstup (`defaultId`);
        /// jinak null (chat neběží, nebo hraje do výchozího - ten už se nahrává).
        /// Přednost má výstup s běžící relací (Active - hovor); relace bez běžícího
        /// proudu (Inactive) jen když žádná běžící není.
        /// </summary>
        internal static string FindDevice(IMMDeviceEnumerator enumerator, string defaultId, string otherId = null)
        {
            const int ERender = 0;
            const int DeviceStateActive = 1;
            const int SessionActive = 1;
            const int SessionExpired = 2;
            const int ClsctxAll = 0x17;
            IMMDeviceCollection devices = null;
            string inactive = null;
            try
            {
                if (enumerator.EnumAudioEndpoints(ERender, DeviceStateActive, out devices) != 0 || devices == null) return null;
                uint count;
                if (devices.GetCount(out count) != 0) return null;
                for (uint d = 0; d < count; d++)
                {
                    IMMDevice device = null;
                    IAudioSessionManager2 manager = null;
                    IAudioSessionEnumerator sessions = null;
                    try
                    {
                        if (devices.Item(d, out device) != 0 || device == null) continue;
                        string id;
                        if (device.GetId(out id) != 0 || string.IsNullOrEmpty(id) || id == defaultId || id == otherId) continue;
                        Guid iid = new Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F");
                        object o;
                        if (device.Activate(ref iid, ClsctxAll, IntPtr.Zero, out o) != 0 || o == null) continue;
                        manager = (IAudioSessionManager2)o;
                        if (manager.GetSessionEnumerator(out sessions) != 0 || sessions == null) continue;
                        int n;
                        if (sessions.GetCount(out n) != 0) continue;
                        for (int i = 0; i < n; i++)
                        {
                            IAudioSessionControl2 session = null;
                            try
                            {
                                if (sessions.GetSession(i, out session) != 0 || session == null) continue;
                                int state;
                                if (session.GetState(out state) != 0 || state == SessionExpired) continue;
                                uint pid;
                                if (session.GetProcessId(out pid) != 0 || pid == 0) continue;
                                string name;
                                try
                                {
                                    using (Process p = Process.GetProcessById((int)pid)) name = p.ProcessName;
                                }
                                catch (Exception)
                                {
                                    continue; // proces mezitím skončil
                                }
                                if (!IsChat(name)) continue;
                                if (state == SessionActive) return id;
                                if (inactive == null) inactive = id;
                            }
                            finally
                            {
                                if (session != null) Marshal.ReleaseComObject(session);
                            }
                        }
                    }
                    catch (Exception)
                    {
                        // zařízení zmizelo / nejde otevřít - další
                    }
                    finally
                    {
                        if (sessions != null) Marshal.ReleaseComObject(sessions);
                        if (manager != null) Marshal.ReleaseComObject(manager);
                        if (device != null) Marshal.ReleaseComObject(device);
                    }
                }
                return inactive;
            }
            finally
            {
                if (devices != null) Marshal.ReleaseComObject(devices);
            }
        }
    }

    public static class Capture
    {
        const int ShareModeShared = 0;
        const int StreamFlagsLoopback = 0x00020000;
        const int BufferFlagsSilent = 0x2;
        const int ClsctxAll = 0x17;
        const int DeviceInvalidated = unchecked((int)0x88890004);
        /// <summary>E_NOTFOUND: žádný výchozí výstup (odpojená sluchátka, restart ovladače).</summary>
        const int NotFound = unchecked((int)0x80070490);
        const int BufferEmpty = 0x08890001;
        const int ERender = 0;
        const int EConsole = 0;

        static Stream output;
        /// <summary>Appka chce hlasový chat zvlášť (KINE_LOOPBACK_SPLIT=1): chat = zvuk jeho procesu, hra = všechno kromě něj.</summary>
        static bool splitWanted = Environment.GetEnvironmentVariable("KINE_LOOPBACK_SPLIT") == "1";
        /// <summary>Zvuk procesu tady nejde (starší Windows, chyba) - do konce běhu postaru přes zařízení.</summary>
        static bool splitFailed;
        /// <summary>CaptureDevice skončilo jen proto, že se má otevřít jinak (chat začal / skončil / má jiný proces).</summary>
        static bool reopenForSplit;
        /// <summary>Zvuk procesu se tentokrát povedlo otevřít (chyba až potom = zkusit znovu, ne vzdát).</summary>
        static bool procOpened;
        static readonly object writeLock = new object();
        /// <summary>Zařízení už jednou šlo otevřít (poslal se formát) - když pak zmizí, čeká se, až zase bude.</summary>
        static bool opened;

        static void Send(byte type, byte[] payload, int length)
        {
            byte[] head = new byte[5];
            head[0] = type;
            head[1] = (byte)length;
            head[2] = (byte)(length >> 8);
            head[3] = (byte)(length >> 16);
            head[4] = (byte)(length >> 24);
            lock (writeLock)
            {
                output.Write(head, 0, 5);
                if (length > 0) output.Write(payload, 0, length);
                output.Flush();
            }
        }

        static void SendText(byte type, string text)
        {
            byte[] b = Encoding.UTF8.GetBytes(text ?? "");
            Send(type, b, b.Length);
        }

        /// <summary>Chyba = záporné HRESULT (kladné jsou úspěchy s poznámkou, třeba "zásobník je prázdný").</summary>
        static void Check(int hr, string what)
        {
            if (hr < 0) throw new COMException(what + " 0x" + hr.ToString("X8"), hr);
        }

        /// <summary>Appka skončila (zavřela stdin) -> konec i tady, ať pomocník nezůstane viset.</summary>
        static void WatchStdin()
        {
            try
            {
                Stream input = Console.OpenStandardInput();
                byte[] b = new byte[64];
                while (input.Read(b, 0, b.Length) > 0)
                {
                }
            }
            catch (Exception)
            {
            }
            Environment.Exit(0);
        }

        public static int Run()
        {
            output = Console.OpenStandardOutput();
            Thread watch = new Thread(WatchStdin);
            watch.IsBackground = true;
            watch.Start();
            byte[] magic = Encoding.ASCII.GetBytes("KLB1");
            lock (writeLock)
            {
                output.Write(magic, 0, magic.Length);
                output.Flush();
            }
            int result = 0;
            string mode = Environment.GetEnvironmentVariable("KINE_LOOPBACK_MODE");
            // WASAPI chce vlákno MTA (PowerShell běží v STA).
            Thread worker = new Thread(delegate ()
            {
                result = mode == "list" ? ListOutputs() : mode == "chat" ? ChatLoop() : Loop();
            });
            try
            {
                worker.SetApartmentState(ApartmentState.MTA);
            }
            catch (Exception)
            {
                // mimo Windows (zkouška) apartmány nejsou
            }
            worker.Start();
            worker.Join();
            return result;
        }

        static int Loop()
        {
            // Zařízení zmizelo, změnilo formát (přepnutí 7.1, odpojení) nebo se přepnul výchozí výstup: otevřít znovu - nejvýš
            // 5x za minutu, pak to vzdát (appka nahrává dál bez zvuku hry a řekne proč).
            int[] reopenTimes = new int[5];
            int reopenIndex = 0;
            int goneSince = 0;
            string fixedId = EnvId("KINE_LOOPBACK_DEVICE");
            while (true)
            {
                try
                {
                    // Vybraný výstup, když je; jinak výchozí (a čeká se, až se vybraný vrátí).
                    string target = null;
                    if (fixedId != null)
                    {
                        IMMDeviceEnumerator en = (IMMDeviceEnumerator)(new MMDeviceEnumeratorCom());
                        try
                        {
                            target = DeviceActive(en, fixedId) ? fixedId : null;
                        }
                        finally
                        {
                            Marshal.ReleaseComObject(en);
                        }
                    }
                    // Hlasový chat zvlášť: zvuk hry = všechno kromě procesu chatu (jen s výchozím výstupem).
                    int chatPid = 0;
                    if (splitWanted && !splitFailed && fixedId == null)
                    {
                        IMMDeviceEnumerator se = (IMMDeviceEnumerator)(new MMDeviceEnumeratorCom());
                        try { chatPid = SplitPid(se, false); }
                        finally { Marshal.ReleaseComObject(se); }
                    }
                    reopenForSplit = false;
                    if (chatPid != 0)
                    {
                        try
                        {
                            CaptureDevice(null, null, false, chatPid, false);
                        }
                        catch (IOException)
                        {
                            throw;
                        }
                        catch (Exception)
                        {
                            // Nešlo to ani otevřít (starší Windows…): postaru celý výstup. Chyba až za běhu
                            // (přepnutý výstup, restart zvuku): za chvilku znovu.
                            if (!procOpened) splitFailed = true;
                            else Thread.Sleep(300);
                        }
                        continue;
                    }
                    CaptureDevice(target, fixedId, false);
                    if (reopenForSplit) continue;
                    // Normální návrat jen když se vybraný výstup vrátil - otevřít ho.
                    if (fixedId == null) return 0;
                    continue;
                }
                catch (COMException e)
                {
                    // Výchozí výstup úplně zmizel (sluchátka odpojená, ovladač se restartuje): po
                    // prvním úspěšném otevření se čeká, až zase bude - nejvýš 2 minuty.
                    if (opened && e.ErrorCode == NotFound)
                    {
                        if (goneSince == 0) goneSince = Environment.TickCount;
                        if (Environment.TickCount - goneSince > 120000)
                        {
                            SendText((byte)'E', "no output device: " + e.Message);
                            return 2;
                        }
                        Thread.Sleep(2000);
                        continue;
                    }
                    goneSince = 0;
                    if (e.ErrorCode != DeviceInvalidated)
                    {
                        SendText((byte)'E', e.Message);
                        return 2;
                    }
                    int now = Environment.TickCount;
                    int oldest = reopenTimes[reopenIndex];
                    if (oldest != 0 && now - oldest < 60000)
                    {
                        SendText((byte)'E', "device keeps changing: " + e.Message);
                        return 2;
                    }
                    reopenTimes[reopenIndex] = now;
                    reopenIndex = (reopenIndex + 1) % reopenTimes.Length;
                    Thread.Sleep(300);
                }
                catch (IOException)
                {
                    return 0; // appka zavřela rouru
                }
                catch (Exception e)
                {
                    try { SendText((byte)'E', e.GetType().Name + ": " + e.Message); } catch (Exception) { }
                    return 2;
                }
            }
        }

        /// <summary>Id zařízení z proměnné prostředí (prázdné = null).</summary>
        static string EnvId(string name)
        {
            string v = Environment.GetEnvironmentVariable(name);
            return string.IsNullOrEmpty(v) ? null : v.Trim();
        }

        /// <summary>Je výstup s tímhle id připojený a zapnutý?</summary>
        internal static bool DeviceActive(IMMDeviceEnumerator enumerator, string id)
        {
            if (string.IsNullOrEmpty(id)) return false;
            IMMDevice d = null;
            try
            {
                if (enumerator.GetDevice(id, out d) != 0 || d == null) return false;
                int state;
                return d.GetState(out state) == 0 && state == 1;
            }
            catch (Exception)
            {
                return false;
            }
            finally
            {
                if (d != null) Marshal.ReleaseComObject(d);
            }
        }

        /// <summary>
        /// Které výstupy hlasový chat přeskočí (ty nahrává zvuk hry): vybraný výstup, a když
        /// zrovna není (nahrává se náhradou výchozí), i výchozí. Bez výběru jen výchozí.
        /// </summary>
        static void ChatExclusions(IMMDeviceEnumerator enumerator, out string first, out string second)
        {
            string chosen = EnvId("KINE_LOOPBACK_EXCLUDE");
            if (chosen == null)
            {
                first = DefaultDeviceId(enumerator);
                second = null;
                return;
            }
            first = chosen;
            second = DeviceActive(enumerator, chosen) ? null : DefaultDeviceId(enumerator);
        }

        /// <summary>
        /// Proces chatu, který se má nahrávat zvlášť (0 = tentokrát postaru, celé zařízení). Obě strany
        /// (hra i chat) se rozhodují podle stejného pravidla, ať chat není dvakrát ani nikde:
        ///  - hra: chat hraje do JINÉHO výstupu než výchozí (sluchátka zvolená v Discordu, SteelSeries Sonar)
        ///    -> ve výchozím výstupu není a vynechávat se nemusí. "Všechno kromě chatu" by navíc u virtuálních
        ///    mixérů přidalo zvuk podruhé (mixér ho přehrává dál pod svým jménem).
        ///  - chat: vždycky přímo z procesu; s ručně vybraným výstupem hry jen když hraje jinam než do něj
        ///    (jinak už ve zvuku hry je).
        /// </summary>
        static int SplitPid(IMMDeviceEnumerator enumerator, bool forChat)
        {
            if (!splitWanted || splitFailed) return 0;
            int pid = ChatApps.RootPid();
            if (pid == 0) return 0;
            if (forChat && EnvId("KINE_LOOPBACK_EXCLUDE") == null) return pid;
            bool elsewhere;
            try { elsewhere = FindChat(enumerator) != null; } catch (Exception) { elsewhere = false; }
            return forChat == elsewhere ? pid : 0;
        }

        static string FindChat(IMMDeviceEnumerator enumerator)
        {
            string a, b;
            ChatExclusions(enumerator, out a, out b);
            return ChatApps.FindDevice(enumerator, a, b);
        }

        [DllImport("ole32.dll")]
        static extern int PropVariantClear(ref PropVariant pv);

        /// <summary>Přátelský název zařízení ("Sluchátka (HyperX Cloud Stinger 3)").</summary>
        static string FriendlyName(IMMDevice device)
        {
            IPropertyStore store = null;
            try
            {
                if (device.OpenPropertyStore(0, out store) != 0 || store == null) return null;
                PropertyKey key = new PropertyKey();
                key.fmtid = new Guid("a45c254e-df1c-4efd-8020-67d146a850e0");
                key.pid = 14;
                PropVariant v;
                if (store.GetValue(ref key, out v) != 0) return null;
                try
                {
                    return v.vt == 31 && v.p != IntPtr.Zero ? Marshal.PtrToStringUni(v.p) : null;
                }
                finally
                {
                    PropVariantClear(ref v);
                }
            }
            catch (Exception)
            {
                return null;
            }
            finally
            {
                if (store != null) Marshal.ReleaseComObject(store);
            }
        }

        internal static string JsonString(string s)
        {
            StringBuilder b = new StringBuilder("\"");
            foreach (char ch in s ?? "")
            {
                if (ch == '"' || ch == '\\') b.Append('\\').Append(ch);
                else if (ch < 0x20) b.Append("\\u").Append(((int)ch).ToString("x4"));
                else b.Append(ch);
            }
            return b.Append('"').ToString();
        }

        /// <summary>Režim "list": aktivní výstupy jako JSON (zpráva 'L') a konec.</summary>
        static int ListOutputs()
        {
            IMMDeviceEnumerator enumerator = (IMMDeviceEnumerator)(new MMDeviceEnumeratorCom());
            IMMDeviceCollection devices = null;
            try
            {
                string def = DefaultDeviceId(enumerator);
                StringBuilder json = new StringBuilder("[");
                if (enumerator.EnumAudioEndpoints(ERender, 1, out devices) == 0 && devices != null)
                {
                    uint count;
                    if (devices.GetCount(out count) == 0)
                    {
                        bool first = true;
                        for (uint i = 0; i < count; i++)
                        {
                            IMMDevice d = null;
                            try
                            {
                                if (devices.Item(i, out d) != 0 || d == null) continue;
                                string id;
                                if (d.GetId(out id) != 0 || string.IsNullOrEmpty(id)) continue;
                                string name = FriendlyName(d) ?? id;
                                if (!first) json.Append(',');
                                first = false;
                                json.Append("{\"id\":").Append(JsonString(id)).Append(",\"name\":").Append(JsonString(name)).Append(",\"default\":").Append(id == def ? "true" : "false").Append('}');
                            }
                            finally
                            {
                                if (d != null) Marshal.ReleaseComObject(d);
                            }
                        }
                    }
                }
                json.Append(']');
                SendText((byte)'L', json.ToString());
                return 0;
            }
            catch (Exception e)
            {
                try { SendText((byte)'E', e.GetType().Name + ": " + e.Message); } catch (Exception) { }
                return 2;
            }
            finally
            {
                if (devices != null) Marshal.ReleaseComObject(devices);
                Marshal.ReleaseComObject(enumerator);
            }
        }

        /// <summary>Formát "nic se nenahrává" (prázdné id zařízení) - hlasový chat hraje do výchozího výstupu, nebo neběží.</summary>
        static void SendIdle()
        {
            byte[] head = new byte[12];
            BitConverter.GetBytes((uint)48000).CopyTo(head, 0);
            BitConverter.GetBytes((ushort)2).CopyTo(head, 4);
            BitConverter.GetBytes((uint)0x3).CopyTo(head, 8);
            Send((byte)'F', head, head.Length);
        }

        /// <summary>
        /// Režim "chat": najít výstup s hlasovým chatem (jiný než výchozí) a nahrávat ho; když se chat
        /// přesune nebo skončí, vrátit se k hledání. Chyby nejsou konec - jen se chvíli počká.
        /// </summary>
        static int ChatLoop()
        {
            IMMDeviceEnumerator enumerator = (IMMDeviceEnumerator)(new MMDeviceEnumeratorCom());
            string first = null;
            try
            {
                first = FindChat(enumerator);
            }
            catch (Exception)
            {
                first = null;
            }
            // Bez chatu na jiném výstupu hned "nic" - appka podle toho pozná, že nic míchat nemusí.
            // Když se chat bude brát z procesu, nehlásit nejdřív "nic" (hned by to vystřídal opak).
            if (first == null && SplitPid(enumerator, true) == 0) SendIdle();
            int failures = 0;
            while (true)
            {
                // Nově: zvuk přímo z procesu chatu (ať hraje do kteréhokoli výstupu, i do výchozího).
                int chatPid = SplitPid(enumerator, true);
                if (chatPid != 0)
                {
                    try
                    {
                        CaptureDevice(null, null, true, chatPid, true);
                        failures = 0;
                    }
                    catch (IOException)
                    {
                        return 0;
                    }
                    catch (Exception)
                    {
                        if (!procOpened) splitFailed = true;
                        else Thread.Sleep(500);
                    }
                    try
                    {
                        SendIdle();
                    }
                    catch (IOException)
                    {
                        return 0;
                    }
                    first = null;
                    continue;
                }
                string target = first;
                first = null;
                if (target == null)
                {
                    try
                    {
                        target = FindChat(enumerator);
                    }
                    catch (Exception)
                    {
                        target = null;
                    }
                }
                if (target == null)
                {
                    Thread.Sleep(2000);
                    continue;
                }
                try
                {
                    CaptureDevice(target, null, true);
                    failures = 0;
                }
                catch (IOException)
                {
                    return 0; // appka zavřela rouru
                }
                catch (Exception)
                {
                    failures++;
                    Thread.Sleep(Math.Min(30000, 2000 * failures));
                }
                try
                {
                    SendIdle();
                }
                catch (IOException)
                {
                    return 0;
                }
            }
        }

        /// <summary>Id současného výchozího výstupu (null = teď žádný / nejde zjistit).</summary>
        static string DefaultDeviceId(IMMDeviceEnumerator enumerator)
        {
            IMMDevice now = null;
            try
            {
                if (enumerator.GetDefaultAudioEndpoint(ERender, EConsole, out now) != 0 || now == null) return null;
                string id;
                return now.GetId(out id) == 0 ? id : null;
            }
            catch (Exception)
            {
                return null;
            }
            finally
            {
                if (now != null) Marshal.ReleaseComObject(now);
            }
        }

        /// <summary>
        /// Nahrává loopback výstupu: `deviceId` null = výchozí (při přepnutí výchozího výstupu
        /// výjimka - otevře se znovu), jinak daný výstup. `chatMode`: výstup hlasového chatu -
        /// když chat hraje jinam (nebo skončí), vrátí se. `wantedId`: vybraný výstup pro zvuk
        /// hry - nahrává-li se náhradou výchozí, vrátí se, jakmile je vybraný zase připojený.
        /// </summary>
        static void CaptureDevice(string deviceId, string wantedId, bool chatMode, int procPid = 0, bool procInclude = false)
        {
            string chatDevice = chatMode ? deviceId : null;
            IMMDeviceEnumerator enumerator = (IMMDeviceEnumerator)(new MMDeviceEnumeratorCom());
            IMMDevice device = null;
            IAudioClient client = null;
            IAudioCaptureClient capture = null;
            IntPtr mixFormat = IntPtr.Zero;
            try
            {
                string id;
                WaveFormat format;
                AutoResetEvent procEvent = null;
                procOpened = false;
                if (procPid != 0)
                {
                    // Zvuk procesu: formát si určíme sami, Windows chce i událost (jako v ukázce od Microsoftu).
                    client = ProcessAudio.Activate(procPid, procInclude);
                    mixFormat = ProcessAudio.Format();
                    format = WaveFormat.FromPointer(mixFormat);
                    id = procInclude ? "process:" + procPid : (DefaultDeviceId(enumerator) ?? "default");
                    Check(client.Initialize(ShareModeShared, StreamFlagsLoopback | 0x00040000, 2000000, 0, mixFormat, IntPtr.Zero), "Initialize");
                    procEvent = new AutoResetEvent(false);
                    Check(client.SetEventHandle(procEvent.SafeWaitHandle.DangerousGetHandle()), "SetEventHandle");
                    procOpened = true;
                }
                else
                {
                    if (deviceId == null) Check(enumerator.GetDefaultAudioEndpoint(ERender, EConsole, out device), "GetDefaultAudioEndpoint");
                    else Check(enumerator.GetDevice(deviceId, out device), "GetDevice");
                    if (device.GetId(out id) != 0) id = deviceId ?? "";
                    Guid iidClient = new Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2");
                    object o;
                    Check(device.Activate(ref iidClient, ClsctxAll, IntPtr.Zero, out o), "Activate");
                    client = (IAudioClient)o;
                    Check(client.GetMixFormat(out mixFormat), "GetMixFormat");
                    format = WaveFormat.FromPointer(mixFormat);
                    // Sdílený režim, formát zařízení (ten Windows u loopbacku vždycky vezme), zásobník 200 ms.
                    Check(client.Initialize(ShareModeShared, StreamFlagsLoopback, 2000000, 0, mixFormat, IntPtr.Zero), "Initialize");
                }
                Guid iidCapture = new Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317");
                object c;
                Check(client.GetService(ref iidCapture, out c), "GetService");
                capture = (IAudioCaptureClient)c;
                Downmix mix = new Downmix(format);

                byte[] idBytes = Encoding.UTF8.GetBytes(id ?? "");
                byte[] head = new byte[12 + idBytes.Length];
                BitConverter.GetBytes((uint)format.SampleRate).CopyTo(head, 0);
                BitConverter.GetBytes((ushort)format.Channels).CopyTo(head, 4);
                BitConverter.GetBytes((uint)format.ChannelMask).CopyTo(head, 8);
                idBytes.CopyTo(head, 12);
                Send((byte)'F', head, head.Length);
                opened = true;

                Check(client.Start(), "Start");
                int lastDefaultCheck = Environment.TickCount;
                int lastSplitCheck = Environment.TickCount;
                // Posílá se po ~20 ms (méně zpráv, pořád malé zpoždění).
                int chunkFrames = Math.Max(64, format.SampleRate / 50);
                float[] pending = new float[chunkFrames * 2 * 4];
                int pendingFrames = 0;
                byte[] raw = new byte[format.BlockAlign * 4096];
                byte[] outBytes = new byte[pending.Length * 4];
                while (true)
                {
                    // Windows posílá zvuk po 10 ms - častější buzení jen pálí procesor (dřív 5 ms).
                    Thread.Sleep(10);
                    // Výchozí výstup se přepnul (třeba z reproduktorů na sluchátka), staré zařízení
                    // ale zůstalo - zachytávání by běželo dál z něj a mlčelo. Jednou za vteřinu se
                    // zeptat a jít za ním (jako "Zvuk plochy" v OBS); znovu se otevře stejnou cestou
                    // jako po odpojení.
                    // Hlasový chat zvlášť: proces chatu skončil / je jiný / právě začal -> otevřít znovu správně.
                    if (splitWanted && !splitFailed && (procPid != 0 || (!chatMode && deviceId == null && wantedId == null)) && Environment.TickCount - lastSplitCheck >= 2000)
                    {
                        lastSplitCheck = Environment.TickCount;
                        if (SplitPid(enumerator, chatMode) != procPid)
                        {
                            reopenForSplit = true;
                            return;
                        }
                    }
                    if (chatDevice != null && Environment.TickCount - lastDefaultCheck >= 2000)
                    {
                        // Hlasový chat se přesunul (nebo skončil, nebo jde do výchozího výstupu): zpátky k hledání.
                        lastDefaultCheck = Environment.TickCount;
                        string now = FindChat(enumerator);
                        if (now != chatDevice) return;
                    }
                    if (procPid == 0 && !chatMode && deviceId == null && !string.IsNullOrEmpty(id) && Environment.TickCount - lastDefaultCheck >= 1000)
                    {
                        lastDefaultCheck = Environment.TickCount;
                        // Náhradou za vybraný výstup se nahrává výchozí - vybraný je zpátky: otevřít ho.
                        if (wantedId != null && DeviceActive(enumerator, wantedId)) return;
                        string current = DefaultDeviceId(enumerator);
                        if (!string.IsNullOrEmpty(current) && current != id)
                            throw new COMException("default output changed", DeviceInvalidated);
                    }
                    uint packet;
                    bool gotAny = false;
                    Check(capture.GetNextPacketSize(out packet), "GetNextPacketSize");
                    while (packet > 0)
                    {
                        gotAny = true;
                        IntPtr data;
                        uint frames, flags;
                        ulong devicePosition, qpc;
                        int got = capture.GetBuffer(out data, out frames, out flags, out devicePosition, out qpc);
                        if (got == BufferEmpty) break;
                        Check(got, "GetBuffer");
                        int n = (int)frames;
                        int bytes = n * format.BlockAlign;
                        if (raw.Length < bytes) raw = new byte[bytes];
                        if ((flags & BufferFlagsSilent) != 0) Array.Clear(raw, 0, bytes);
                        else Marshal.Copy(data, raw, 0, bytes);
                        Check(capture.ReleaseBuffer(frames), "ReleaseBuffer");
                        if ((pendingFrames + n) * 2 > pending.Length)
                        {
                            float[] bigger = new float[(pendingFrames + n) * 2 * 2];
                            Array.Copy(pending, bigger, pendingFrames * 2);
                            pending = bigger;
                            outBytes = new byte[bigger.Length * 4];
                        }
                        mix.Convert(raw, n, pending, pendingFrames * 2);
                        pendingFrames += n;
                        if (pendingFrames >= chunkFrames)
                        {
                            Buffer.BlockCopy(pending, 0, outBytes, 0, pendingFrames * 8);
                            Send((byte)'A', outBytes, pendingFrames * 8);
                            pendingFrames = 0;
                        }
                        Check(capture.GetNextPacketSize(out packet), "GetNextPacketSize");
                    }
                    // Tohle kolo nic nepřišlo (ticho - Windows pak loopbacku nic neposílá): odeslat zbytek hned.
                    // Jinak se čeká na celých ~20 ms - polovina zpráv appce (dřív šel každý kousek zvlášť).
                    if (!gotAny && pendingFrames > 0)
                    {
                        Buffer.BlockCopy(pending, 0, outBytes, 0, pendingFrames * 8);
                        Send((byte)'A', outBytes, pendingFrames * 8);
                        pendingFrames = 0;
                    }
                }
            }
            finally
            {
                if (client != null)
                {
                    try { client.Stop(); } catch (Exception) { }
                }
                if (mixFormat != IntPtr.Zero) Marshal.FreeCoTaskMem(mixFormat);
                if (capture != null) Marshal.ReleaseComObject(capture);
                if (client != null) Marshal.ReleaseComObject(client);
                if (device != null) Marshal.ReleaseComObject(device);
                Marshal.ReleaseComObject(enumerator);
            }
        }
    }
}
