// Náhrada modulu electron pro testy přihlášení (tests/authOffline.test.mjs): složka s daty
// z KINE_TEST_AUTH_DIR, "šifrování" je jen obal (v testu nejde o něj, ale o to, co se uloží).
export const app = {
  getPath: () => process.env.KINE_TEST_AUTH_DIR ?? '.',
  getVersion: () => '0.0.0-test',
};
export const safeStorage = {
  isEncryptionAvailable: () => true,
  getSelectedStorageBackend: () => 'gnome_libsecret',
  encryptString: (text) => Buffer.from(`enc:${text}`, 'utf8'),
  decryptString: (buf) => {
    const text = Buffer.from(buf).toString('utf8');
    if (!text.startsWith('enc:')) throw new Error('not encrypted');
    return text.slice(4);
  },
};
export const shell = { openExternal: async () => undefined };
