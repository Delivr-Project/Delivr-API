/** A real OpenPGP message for a throwaway key. The API never decrypts, so no key is needed here. */
export const PGP_MESSAGE = `-----BEGIN PGP MESSAGE-----

wV4DKbatpb3bvqgSAQdA/3TolOrvK/oZYDysP92/HQH7vz35tuH/6C+zZ4oe
Zl4wANQhoBuOgzSSmmkwdtnu5dBERbEIa1UgqNR04A+MQ8RFPGgZ9z5Ex7Wj
cpo3MlKy0j0BL6H94gVYzVMnBouJn0VumLlWfUwMCArQm/Pg/i6is4Tpm0Uv
TJMeEZe1H29Koq3ycng2b42F83gE4XYN
=wMFF
-----END PGP MESSAGE-----
`;

/** A PGP/MIME mail as other mail clients write it (RFC 3156). */
export function pgpMimeSource(options: { subject?: string; message?: string; contentType?: string; firstPart?: string } = {}): string {
    const {
        subject = "Encrypted",
        message = PGP_MESSAGE,
        contentType = 'multipart/encrypted; protocol="application/pgp-encrypted"',
        firstPart
    } = options;

    const parts = [
        ...(firstPart ? [firstPart] : []),
        "Content-Type: application/pgp-encrypted\n\nVersion: 1\n",
        `Content-Type: application/octet-stream; name="encrypted.asc"\nContent-Disposition: inline; filename="encrypted.asc"\n\n${message}`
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
