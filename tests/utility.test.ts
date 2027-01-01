import { describe, expect, test, spyOn } from "bun:test";
import { AuthUtils } from "../src/api/utils/authHandler";
import { SMTPAccount } from "../src/utils/mails/backends/smtp";
import { InetModels } from "../src/api/utils/shared-models/inetModels";
import { ObjectEncryption } from "../src/utils/crypto/objectCrypt";
import { LCrypt } from "../src/utils/crypto/lcrypt";
import { MailAccountEncryption } from "../src/utils/crypto/mailCrypt";
import { ConfigHandler } from "../src/utils/config";
import { MailRessource } from "../src/utils/mails/ressources/mail";
import { MailParser } from "../src/utils/mails/parser";
import { BINARY_PGP_MESSAGE, PGP_MESSAGE, pgpMimeSource } from "./helpers/pgp";

describe("Utility Tests", () => {

    test("Encryption and Decryption", async () => {
        const key = LCrypt.randomBytes(16).toString("hex");

        const originalText = SMTPAccount.fromConfig({
            host: "smtp.example.com",
            port: 587,
            username: "test@test.com",
            password: "SuperSecretPassword",
            useSSL: InetModels.Mail.EncryptionEnum.STARTTLS
        });

        const encrypted = ObjectEncryption.encrypt(originalText, key);
        const decrypted = ObjectEncryption.decrypt<SMTPAccount.ConfigOptions>(encrypted, key);

        expect(decrypted.host).toEqual(originalText.host);
        expect(decrypted.port).toEqual(originalText.port);
        expect(decrypted.username).toEqual(originalText.username);
        expect(decrypted.password).toEqual(originalText.password);
        expect(decrypted.useSSL).toEqual(originalText.useSSL);

    });

    test("Mail Account Credentials Encryption and Decryption", async () => {
        const original_stmp = SMTPAccount.fromConfig({
            host: "smtp.example.com",
            port: 587,
            username: "test@test.com",
            password: "SuperSecretPassword",
            useSSL: InetModels.Mail.EncryptionEnum.STARTTLS
        });

        expect(original_stmp).not.toBeNull();
        if (!original_stmp) return;

        const encrypted_smtp = MailAccountEncryption.encryptSMTPData(original_stmp);
        expect(encrypted_smtp).not.toBeNull();
        if (!encrypted_smtp) return;

        const decrypted_smtp = MailAccountEncryption.decryptSMTPData(encrypted_smtp!);

        expect(decrypted_smtp).not.toBeNull();
        if (!decrypted_smtp) return;

        expect(decrypted_smtp.host).toEqual(original_stmp.host);
        expect(decrypted_smtp.port).toEqual(original_stmp.port);
        expect(decrypted_smtp.username).toEqual(original_stmp.username);
        expect(decrypted_smtp.password).toEqual(original_stmp.password);
        expect(decrypted_smtp.useSSL).toEqual(original_stmp.useSSL);

    });

    test("Raw SMTP sending rejects messages without an envelope", async () => {
        const smtp = SMTPAccount.fromConfig({
            host: "smtp.example.com",
            port: 587,
            username: "test@test.com",
            password: "test-password",
            useSSL: InetModels.Mail.EncryptionEnum.STARTTLS
        });
        const baseMail = {
            from: { address: "sender@example.com" },
            to: [{ address: "receiver@example.com" }],
            cc: [],
            bcc: []
        } as unknown as MailRessource.IMail;

        await expect(smtp.sendRaw("Subject: test\r\n\r\nbody", { ...baseMail, from: undefined })).resolves.toBeNull();
        await expect(smtp.sendRaw("Subject: test\r\n\r\nbody", { ...baseMail, to: [] })).resolves.toBeNull();
    });

    test("Raw SMTP sending keeps Bcc in the envelope but removes its header", async () => {
        const smtp = SMTPAccount.fromConfig({
            host: "smtp.example.com",
            port: 587,
            username: "test@test.com",
            password: "test-password",
            useSSL: InetModels.Mail.EncryptionEnum.STARTTLS
        });
        let sentOptions: any;
        (smtp as any).client.sendMail = async (options: any) => {
            sentOptions = options;
            return { messageId: "test-message-id" };
        };

        const binaryBody = Buffer.from([0, 255, 1, 254, 2]);
        const source = Buffer.concat([
            Buffer.from(
                "From: sender@example.com\r\n" +
                "To: receiver@example.com\r\n" +
                "Bcc: hidden@example.com,\r\n" +
                " another-hidden@example.com\r\n" +
                "Subject: test\r\n\r\n"
            ),
            binaryBody
        ]);
        const mail = {
            from: { address: "sender@example.com" },
            to: [{ address: "receiver@example.com" }],
            cc: [],
            bcc: [
                { address: "hidden@example.com" },
                { address: "another-hidden@example.com" }
            ]
        } as unknown as MailRessource.IMail;

        const result = await smtp.sendRaw(source, mail);

        expect(result?.messageId).toBe("test-message-id");
        expect(sentOptions.envelope).toEqual({
            from: "sender@example.com",
            to: ["receiver@example.com", "hidden@example.com", "another-hidden@example.com"]
        });
        expect(sentOptions.raw.toString("latin1")).not.toMatch(/^Bcc\s*:/mi);
        expect((sentOptions.raw as Buffer).subarray(-binaryBody.length).equals(binaryBody)).toBe(true);
    });

    test("Raw SMTP sending preserves an LF-only body containing a CRLF separator", async () => {
        const smtp = SMTPAccount.fromConfig({
            host: "smtp.example.com",
            port: 587,
            username: "test@test.com",
            password: "test-password",
            useSSL: InetModels.Mail.EncryptionEnum.STARTTLS
        });
        let sentOptions: any;
        (smtp as any).client.sendMail = async (options: any) => {
            sentOptions = options;
            return { messageId: "lf-message-id" };
        };

        const body = "prefix remains\r\n\r\nsuffix remains";
        const source = [
            "From: sender@example.com",
            "To: receiver@example.com",
            "Bcc: hidden@example.com",
            "Subject: LF message",
            "",
            body
        ].join("\n");
        const mail = {
            from: { address: "sender@example.com" },
            to: [{ address: "receiver@example.com" }],
            cc: [],
            bcc: [{ address: "hidden@example.com" }]
        } as unknown as MailRessource.IMail;

        await smtp.sendRaw(source, mail);

        expect(sentOptions.raw).not.toMatch(/^Bcc\s*:/mi);
        expect(sentOptions.raw).toContain(body);
    });

    /** SMTP account whose transport records each send instead of delivering it. */
    function createRecordingSMTPAccount() {
        const smtp = SMTPAccount.fromConfig({
            host: "smtp.example.com",
            port: 587,
            username: "test@test.com",
            password: "test-password",
            useSSL: InetModels.Mail.EncryptionEnum.STARTTLS
        });
        const sent: any[] = [];
        (smtp as any).client.sendMail = async (options: any) => {
            sent.push(options);
            return { messageId: "generated-by-transport" };
        };
        return { smtp, sent };
    }

    test("Raw SMTP sending removes Bcc from a source without a header/body separator", async () => {
        const { smtp, sent } = createRecordingSMTPAccount();
        const mail = {
            from: { address: "sender@example.com" },
            to: [{ address: "receiver@example.com" }],
            cc: [],
            bcc: [{ address: "hidden@example.com" }, { address: "other@example.com" }]
        } as unknown as MailRessource.IMail;

        for (const lineEnding of ["\r\n", "\n"]) {
            // Headers only: no blank line, Bcc last and folded onto a second line.
            const source = Buffer.from([
                "From: sender@example.com",
                "To: receiver@example.com",
                "Subject: headers only",
                "Bcc: hidden@example.com,",
                " other@example.com",
                ""
            ].join(lineEnding));

            await smtp.sendRaw(source, mail);

            const raw = (sent.at(-1).raw as Buffer).toString("latin1");
            expect(raw).toBe(["From: sender@example.com", "To: receiver@example.com", "Subject: headers only", ""].join(lineEnding));
        }
    });

    test("Raw SMTP sending relays a source without Bcc unchanged", async () => {
        const { smtp, sent } = createRecordingSMTPAccount();
        const source = Buffer.from("From: sender@example.com\r\nTo: receiver@example.com\r\nSubject: plain\r\n\r\nbody");
        const mail = {
            from: { address: "sender@example.com" },
            to: [{ address: "receiver@example.com" }],
            cc: [],
            bcc: []
        } as unknown as MailRessource.IMail;

        await smtp.sendRaw(source, mail);

        expect(sent[0].raw).toBe(source);
    });

    test("Mail priority is read from X-Priority, Importance or X-MSMail-Priority", () => {
        const header = (key: string, value: string) => ({ key: key.toLowerCase(), originalKey: key, value });

        expect(MailParser.parsePriority([header("X-Priority", "1 (Highest)")])).toBe("high");
        expect(MailParser.parsePriority([header("X-Priority", "2")])).toBe("high");
        expect(MailParser.parsePriority([header("X-Priority", "3 (Normal)")])).toBe("normal");
        expect(MailParser.parsePriority([header("X-Priority", "5 (Lowest)")])).toBe("low");
        expect(MailParser.parsePriority([header("X-Priority", "High")])).toBe("high");
        expect(MailParser.parsePriority([header("Importance", "Low")])).toBe("low");
        expect(MailParser.parsePriority([header("X-MSMail-Priority", "High")])).toBe("high");
        expect(MailParser.parsePriority([])).toBe("normal");
    });

    test("PGP-encrypted mails are recognised", async () => {
        const isEncrypted = async (source: string) => (await MailParser.parseMail(1, source, {})).encrypted;
        const withText = (text: string) => `Content-Type: text/plain\r\n\r\n${text}`;

        expect(await isEncrypted(pgpMimeSource())).toBe(true);
        // rewritten by a mail server that doesn't know the type
        expect(await isEncrypted(pgpMimeSource({
            contentType: "multipart/mixed",
            firstPart: "Content-Type: text/plain\n\n"
        }))).toBe(true);
        expect(await isEncrypted(withText(PGP_MESSAGE))).toBe(true);
        expect(await isEncrypted(withText(`Hi,\r\n\r\n${PGP_MESSAGE.replaceAll("\n", "\r\n")}`))).toBe(true);

        expect(await isEncrypted(withText("Hello"))).toBe(false);
        expect(await isEncrypted(withText(PGP_MESSAGE.replace(/^/gm, "> ")))).toBe(false);
        expect(await isEncrypted(withText("It starts with -----BEGIN PGP MESSAGE-----"))).toBe(false);
        expect(await isEncrypted(withText("-----BEGIN PGP SIGNED MESSAGE-----\r\nHash: SHA512\r\n\r\nHello"))).toBe(false);
        expect(await isEncrypted(withText("-----BEGIN PGP PUBLIC KEY BLOCK-----"))).toBe(false);

        // the message was removed from a draft, then a file was attached
        expect(await isEncrypted(pgpMimeSource({ contentType: "multipart/mixed" }).replace("application/octet-stream", "application/pdf"))).toBe(false);

        // only partly loaded: the parts are known from the structure alone
        const partial = await MailParser.parseMail(1, withText(""), {});
        const isEncryptedByStructure = (...attachments: Omit<MailRessource.MailAttachment, "id">[]) =>
            new MailRessource({ ...partial, attachments: attachments.map((attachment, id) => ({ id, ...attachment })) }).encrypted;
        const message = { contentType: "application/octet-stream", size: 600_000 };

        expect(isEncryptedByStructure()).toBe(false);
        expect(isEncryptedByStructure({ contentType: "application/pgp-encrypted", size: 12 }, message)).toBe(true);
        expect(isEncryptedByStructure({ contentType: "application/pgp-encrypted", size: 12 }, { contentType: "text/plain", size: 20 })).toBe(false);
        expect(isEncryptedByStructure({ contentType: "application/pgp-encrypted", size: 900, filename: "backup.asc" }, message)).toBe(false);
    });

    test("A mail with an attached .pgp file is not taken for an encrypted one", async () => {
        const isEncrypted = async (...files: string[]) => {
            const parts = ["Content-Type: text/plain\r\n\r\nSee the attached files", ...files];
            const source = `Content-Type: multipart/mixed; boundary="b"\r\n\r\n${parts.map(part => `--b\r\n${part}\r\n`).join("")}--b--\r\n`;
            return new MailRessource(await MailParser.parseMail(1, source, {})).encrypted;
        };
        const file = (filename: string, type: string, content: string) =>
            `Content-Type: ${type}\r\nContent-Disposition: attachment; filename="${filename}"\r\n\r\n${content}`;

        const other = file("data.bin", "application/octet-stream", "data");
        for (const filename of ["backup.pgp", "backup.gpg"]) {
            for (const content of ["tiny", PGP_MESSAGE.replaceAll("\n", "\r\n")]) {
                const pgpFile = file(filename, "application/pgp-encrypted", content);
                expect(await isEncrypted(pgpFile)).toBe(false);
                expect(await isEncrypted(pgpFile, other)).toBe(false);
                expect(await isEncrypted(other, pgpFile)).toBe(false);
            }
        }
    });

    test("The message of a PGP/MIME mail is read back unchanged, if it is the whole content", async () => {
        const readBack = async (source: string) => (await MailParser.getPgpMessage(source))?.toString().replaceAll("\r\n", "\n").trim();

        expect(await readBack(pgpMimeSource())).toBe(PGP_MESSAGE.trim());
        expect(await MailParser.getPgpMessage(pgpMimeSource({ message: BINARY_PGP_MESSAGE }))).toEqual(BINARY_PGP_MESSAGE);

        for (const otherPart of [
            "Content-Type: text/plain\n\nReadable text",
            "Content-Type: text/html\n\n<p>Readable text</p>",
            "Content-Type: application/pdf\n\nnot the message"
        ]) {
            expect(await readBack(pgpMimeSource({ firstPart: otherPart }))).toBeUndefined();
            expect(await readBack(pgpMimeSource({ lastPart: otherPart }))).toBeUndefined();
        }
        // these parts can be ordinary attachments as well, for example what is left of an encrypted draft
        expect(await readBack(pgpMimeSource({ contentType: "multipart/mixed" }))).toBeUndefined();

        // an armored message in the text is ordinary text to the API
        expect(await MailParser.getPgpMessage(`Content-Type: text/plain\r\n\r\n${PGP_MESSAGE}`)).toBeNull();
    });

    test("SMTP size rejections are recognised", () => {
        expect(SMTPAccount.isMessageTooLargeError({ code: "EMESSAGE", message: "Message size larger than allowed 35882577" })).toBe(true);
        expect(SMTPAccount.isMessageTooLargeError({ code: "EMESSAGE", responseCode: 552, response: "552-5.3.4 Your message exceeded Google's message size limits." })).toBe(true);
        expect(SMTPAccount.isMessageTooLargeError({ responseCode: 552, response: "552 5.2.3 Message length exceeds administrative limit" })).toBe(true);

        // A full mailbox is also a 552, but not a size problem of the message.
        expect(SMTPAccount.isMessageTooLargeError({ code: "EENVELOPE", responseCode: 552, response: "552 5.2.2 Mailbox full" })).toBe(false);
        expect(SMTPAccount.isMessageTooLargeError(new Error("Connection timeout"))).toBe(false);
        expect(SMTPAccount.isMessageTooLargeError("552 5.3.4 Message too big")).toBe(false);
        expect(SMTPAccount.isMessageTooLargeError(null)).toBe(false);
    });
});

describe("AuthUtils.verifyHashedTokenBase", () => {
    test("memoizes a verified token and still rejects wrong ones", async () => {
        const base = AuthUtils.createBaseToken();
        const hash = await AuthUtils.hashTokenBase(base);
        const verify = spyOn(Bun.password, "verify");

        try {
            expect(await AuthUtils.verifyHashedTokenBase(base, hash)).toBe(true);
            expect(await AuthUtils.verifyHashedTokenBase(base, hash)).toBe(true);
            expect(verify).toHaveBeenCalledTimes(1);

            expect(await AuthUtils.verifyHashedTokenBase(AuthUtils.createBaseToken(), hash)).toBe(false);
            expect(await AuthUtils.verifyHashedTokenBase(base, await AuthUtils.hashTokenBase(AuthUtils.createBaseToken()))).toBe(false);
        } finally {
            verify.mockRestore();
        }
    });
});
