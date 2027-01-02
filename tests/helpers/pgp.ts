/** A real OpenPGP message for a throwaway key. The API never decrypts, so no key is needed here. */
export const PGP_MESSAGE = `-----BEGIN PGP MESSAGE-----

wV4DKbatpb3bvqgSAQdA/3TolOrvK/oZYDysP92/HQH7vz35tuH/6C+zZ4oe
Zl4wANQhoBuOgzSSmmkwdtnu5dBERbEIa1UgqNR04A+MQ8RFPGgZ9z5Ex7Wj
cpo3MlKy0j0BL6H94gVYzVMnBouJn0VumLlWfUwMCArQm/Pg/i6is4Tpm0Uv
TJMeEZe1H29Koq3ycng2b42F83gE4XYN
=wMFF
-----END PGP MESSAGE-----
`;

/** A message that isn't armored, as some clients store it although RFC 3156 doesn't allow it. */
export const BINARY_PGP_MESSAGE = Buffer.from(PGP_MESSAGE.split("\n").slice(2, 6).join(""), "base64");

/** A PGP/MIME mail as other mail clients write it (RFC 3156), optionally with parts around it. */
export function pgpMimeSource(options: { subject?: string; message?: string | Buffer; contentType?: string; firstPart?: string; lastPart?: string } = {}): string {
    const {
        subject = "Encrypted",
        message = PGP_MESSAGE,
        contentType = 'multipart/encrypted; protocol="application/pgp-encrypted"',
        firstPart,
        lastPart
    } = options;

    const content = typeof message === "string"
        ? `\n${message}`
        : `Content-Transfer-Encoding: base64\n\n${message.toString("base64")}\n`;

    const parts = [
        ...(firstPart ? [firstPart] : []),
        "Content-Type: application/pgp-encrypted\n\nVersion: 1\n",
        `Content-Type: application/octet-stream; name="encrypted.asc"\nContent-Disposition: inline; filename="encrypted.asc"\n${content}`,
        ...(lastPart ? [lastPart] : [])
    ];

    return [
        "From: Sender <sender@test.com>",
        "To: receiver@test.com",
        `Subject: ${subject}`,
        "MIME-Version: 1.0",
        `Content-Type: ${contentType}; boundary="pgp-boundary"`,
        "",
        ...parts.map(part => `--pgp-boundary\n${part}`),
        "--pgp-boundary--",
        ""
    ].join("\n").replace(/\r?\n/g, "\r\n");
}
