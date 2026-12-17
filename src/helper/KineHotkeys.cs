// Kine Hotkeys - hlídač zkratek pro hry spuštěné jako správce.
//
// Proč: Windows nepředá stisky kláves z okna, které běží jako správce, programu,
// který jako správce neběží (UIPI). Kine běží normálně (jinak by nešlo snímání
// obrazovky) - když Steam / hra běží jako správce, F9 se ke Kine nedostane.
// Tenhle malý program běží jako správce (naplánovaná úloha Windows, kterou Kine
// po jednom potvrzení založí - src/main/elevatedHotkeys.ts) a hlásí Kine jen
// "zkratka číslo N je stisknutá".
//
// Protože běží s vyššími právy než ten, kdo s ním mluví, je schválně hloupý:
//  - nic nespouští, nic nezapisuje, nečte žádné soubory;
//  - hlásí jen číslo zkratky, nikdy jednotlivé klávesy;
//  - zkratku, kterou by šlo zneužít k odposlechu psaní (samotné písmeno, číslo,
//    mezera, Enter… bez Ctrl/Alt/Win), odmítne - Logic.ChordAllowed;
//  - nejvýš 12 zkratek po nejvýš 6 klávesách.
//
// Mluví po řádcích přes pojmenovanou rouru, kterou otevírá Kine:
//   Kine  -> hlídač:  set <ms>|<zkratky>|<blokované>     ("set 12|120;17,120|18,91;")
//   hlídač -> Kine:   hello <verze> <1 = běžím jako správce>
//                     ok <kolik zkratek hlídám>
//                     hit <index>
// Když Kine rouru zavře (skončí, spadne), hlídač skončí taky. Musí jít přeložit
// starým překladačem z .NET Frameworku (C# 5) - překládá ho PowerShell.
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using System.Threading;
using Microsoft.Win32.SafeHandles;

namespace KineHotkeys
{
    public static class Logic
    {
        public const int Version = 1;
        public const int MaxChords = 12;
        public const int MaxKeys = 6;

        /// <summary>Klávesa, kterou se píše text (písmena, čísla, mezera, Enter, numerická klávesnice, interpunkce…).</summary>
        public static bool Typing(int vk)
        {
            if (vk >= 0x30 && vk <= 0x39) return true;   // 0-9
            if (vk >= 0x41 && vk <= 0x5A) return true;   // A-Z
            if (vk >= 0x60 && vk <= 0x6F) return true;   // numerická klávesnice
            if (vk >= 0xBA && vk <= 0xE2) return true;   // interpunkce (OEM)
            return vk == 0x08 || vk == 0x09 || vk == 0x0D || vk == 0x20;
        }

        /// <summary>Ctrl, Alt nebo Win (i levé/pravé) - s nimi se nepíše, jsou to zkratky.</summary>
        public static bool Command(int vk)
        {
            return vk == 0x11 || vk == 0x12 || vk == 0x5B || vk == 0x5C || (vk >= 0xA2 && vk <= 0xA5);
        }

        /// <summary>Smí hlídač tuhle zkratku hlídat? Klávesy 1..254; psací klávesa jen spolu s Ctrl/Alt/Win.</summary>
        public static bool ChordAllowed(int[] chord)
        {
            if (chord == null || chord.Length == 0 || chord.Length > MaxKeys) return false;
            bool typing = false, command = false;
            foreach (int vk in chord)
            {
                if (vk < 1 || vk > 0xFE) return false;
                if (Typing(vk)) typing = true;
                if (Command(vk)) command = true;
            }
            return !typing || command;
        }

        static int[] Numbers(string text)
        {
            var list = new List<int>();
            foreach (string part in (text ?? "").Split(','))
            {
                int n;
                if (part.Length > 0 && part.Length <= 5 && int.TryParse(part, out n)) list.Add(n);
                else if (part.Length > 0) return null;
                if (list.Count > 16) return null;
            }
            return list.ToArray();
        }

        /// <summary>
        /// "set 12|120;17,120|18,91;" -> časování, zkratky a ke každé klávesy, které při ní nesmí být stisknuté.
        /// Nepovolená nebo nečitelná zkratka zůstane na svém místě jako prázdná (index musí sedět s Kine).
        /// </summary>
        public static bool ParseSet(string line, out int ms, out int[][] chords, out int[][] blocked)
        {
            ms = 12; chords = new int[0][]; blocked = new int[0][];
            if (line == null || !line.StartsWith("set ") || line.Length > 2000) return false;
            string[] parts = line.Substring(4).Split('|');
            if (parts.Length != 3) return false;
            int wanted;
            if (!int.TryParse(parts[0], out wanted)) return false;
            ms = Math.Max(5, Math.Min(50, wanted));
            string[] groups = parts[1].Length == 0 ? new string[0] : parts[1].Split(';');
            string[] blocks = parts[2].Split(';');
            if (groups.Length > MaxChords) return false;
            chords = new int[groups.Length][];
            blocked = new int[groups.Length][];
            for (int i = 0; i < groups.Length; i++)
            {
                int[] chord = Numbers(groups[i]);
                int[] block = i < blocks.Length ? Numbers(blocks[i]) : new int[0];
                bool ok = chord != null && block != null && ChordAllowed(chord);
                if (ok) foreach (int vk in block) if (vk < 1 || vk > 0xFE) ok = false;
                chords[i] = ok ? chord : new int[0];
                blocked[i] = ok ? block : new int[0];
            }
            return true;
        }

        public static int Watched(int[][] chords)
        {
            int n = 0;
            foreach (int[] c in chords) if (c.Length > 0) n++;
            return n;
        }

        /// <summary>Je zkratka právě stisknutá? Všechny její klávesy dole a žádná blokovaná.</summary>
        public static bool Down(int[] chord, int[] block, Func<int, bool> key)
        {
            if (chord.Length == 0) return false;
            foreach (int vk in chord) if (!key(vk)) return false;
            foreach (int vk in block) if (key(vk)) return false;
            return true;
        }

        /// <summary>Jméno roury: stejné musí spočítat Kine (elevatedHotkeys.ts pipeName).</summary>
        public static string PipeName(string variant, string user)
        {
            var sb = new StringBuilder("kine-hotkeys-").Append(variant).Append('-');
            foreach (char c in user ?? "") sb.Append(((int)c).ToString("x4"));
            return sb.ToString();
        }

        public static bool VariantOk(string v)
        {
            if (string.IsNullOrEmpty(v) || v.Length > 12) return false;
            foreach (char c in v) if (c < 'a' || c > 'z') return false;
            return true;
        }
    }

    interface ILink
    {
        /// <summary>Řádky, které mezitím přišly; null = druhá strana skončila.</summary>
        List<string> Poll();
        bool Send(string line);
    }

    static class Native
    {
        [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vKey);
        [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        public static extern SafeFileHandle CreateFile(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern bool PeekNamedPipe(SafeFileHandle pipe, IntPtr buffer, uint size, IntPtr read, out uint available, IntPtr left);
    }

    /// <summary>Roura otevřená Kine. Jedno vlákno: napřed se zeptat, kolik bajtů čeká (PeekNamedPipe), pak teprve číst - čtení tak nikdy neblokuje zápis.</summary>
    sealed class PipeLink : ILink
    {
        readonly SafeFileHandle handle;
        readonly FileStream stream;
        readonly StringBuilder pending = new StringBuilder();

        PipeLink(SafeFileHandle h) { handle = h; stream = new FileStream(h, FileAccess.ReadWrite, 1, false); }

        public static PipeLink Open(string name, int waitMs)
        {
            const uint GENERIC_READ = 0x80000000, GENERIC_WRITE = 0x40000000, OPEN_EXISTING = 3;
            // SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION: kdo rouru vlastní, nesmí jednat jménem tohohle (správcovského) procesu.
            const uint FLAGS = 0x00100000 | 0x00010000;
            int until = Environment.TickCount + waitMs;
            while (true)
            {
                SafeFileHandle h = Native.CreateFile(@"\\.\pipe\" + name, GENERIC_READ | GENERIC_WRITE, 0, IntPtr.Zero, OPEN_EXISTING, FLAGS, IntPtr.Zero);
                if (!h.IsInvalid) return new PipeLink(h);
                if (Environment.TickCount - until > 0) return null;
                Thread.Sleep(250);
            }
        }

        public List<string> Poll()
        {
            var lines = new List<string>();
            try
            {
                uint available;
                if (!Native.PeekNamedPipe(handle, IntPtr.Zero, 0, IntPtr.Zero, out available, IntPtr.Zero)) return null;
                if (available == 0) return lines;
                var buf = new byte[Math.Min(available, 4096)];
                int n = stream.Read(buf, 0, buf.Length);
                if (n <= 0) return null;
                pending.Append(Encoding.ASCII.GetString(buf, 0, n));
                if (pending.Length > 8192) return null;
                while (true)
                {
                    string all = pending.ToString();
                    int nl = all.IndexOf('\n');
                    if (nl < 0) break;
                    lines.Add(all.Substring(0, nl).Trim());
                    pending.Remove(0, nl + 1);
                }
                return lines;
            }
            catch { return null; }
        }

        public bool Send(string line)
        {
            try
            {
                byte[] b = Encoding.ASCII.GetBytes(line + "\n");
                stream.Write(b, 0, b.Length);
                stream.Flush();
                return true;
            }
            catch { return false; }
        }
    }

    /// <summary>Zkoušky (--test): místo roury stdin/stdout, místo klávesnice řádky "down 120" / "up 120".</summary>
    sealed class TestLink : ILink
    {
        readonly Queue<string> queue = new Queue<string>();
        bool ended;
        public readonly List<int> Keys = new List<int>();

        public TestLink()
        {
            var t = new Thread(() =>
            {
                string line;
                while ((line = Console.In.ReadLine()) != null) lock (queue) queue.Enqueue(line.Trim());
                lock (queue) ended = true;
            });
            t.IsBackground = true;
            t.Start();
        }

        public List<string> Poll()
        {
            var lines = new List<string>();
            lock (queue)
            {
                while (queue.Count > 0)
                {
                    string line = queue.Dequeue();
                    int vk;
                    if (line.StartsWith("down ") && int.TryParse(line.Substring(5), out vk)) { lock (Keys) if (!Keys.Contains(vk)) Keys.Add(vk); }
                    else if (line.StartsWith("up ") && int.TryParse(line.Substring(3), out vk)) { lock (Keys) Keys.Remove(vk); }
                    else lines.Add(line);
                }
                if (ended && lines.Count == 0) return null;
            }
            return lines;
        }

        public bool Send(string line) { Console.Out.WriteLine(line); Console.Out.Flush(); return true; }
    }

    public static class Program
    {
        static bool IsAdmin()
        {
            try { return new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator); }
            catch { return false; }
        }

        static bool KeyDown(int vk)
        {
            return (Native.GetAsyncKeyState(vk) & 0x8000) != 0;
        }

        public static int Main(string[] args)
        {
            bool test = args.Length > 0 && args[0] == "--test";
            string variant = test ? "test" : args.Length > 0 ? args[0] : "";
            if (!Logic.VariantOk(variant)) return 2;
            ILink link;
            Func<int, bool> key;
            if (test)
            {
                var t = new TestLink();
                link = t;
                key = vk => { lock (t.Keys) return t.Keys.Contains(vk); };
            }
            else
            {
                link = PipeLink.Open(Logic.PipeName(variant, Environment.UserName), 20000);
                if (link == null) return 3;
                key = KeyDown;
            }
            if (!link.Send("hello " + Logic.Version + " " + (test || IsAdmin() ? 1 : 0))) return 4;

            int ms = 12;
            int[][] chords = new int[0][];
            int[][] blocked = new int[0][];
            bool[] was = new bool[0];
            while (true)
            {
                List<string> lines = link.Poll();
                if (lines == null) return 0;
                foreach (string line in lines)
                {
                    int newMs; int[][] newChords; int[][] newBlocked;
                    if (line == "quit") return 0;
                    if (!Logic.ParseSet(line, out newMs, out newChords, out newBlocked)) continue;
                    ms = newMs; chords = newChords; blocked = newBlocked;
                    // Co je při nastavení zrovna stisknuté, se nepočítá jako nový stisk.
                    was = new bool[chords.Length];
                    for (int i = 0; i < chords.Length; i++) was[i] = Logic.Down(chords[i], blocked[i], key);
                    if (!link.Send("ok " + Logic.Watched(chords))) return 0;
                }
                for (int i = 0; i < chords.Length; i++)
                {
                    bool down = Logic.Down(chords[i], blocked[i], key);
                    if (down && !was[i]) { if (!link.Send("hit " + i)) return 0; }
                    was[i] = down;
                }
                Thread.Sleep(ms);
            }
        }
    }
}
