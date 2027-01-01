import { z } from "zod";
import type { OpenAPIV3_1 } from "openapi-types";
import { MailRessource } from "../../../../../../../utils/mails/ressources/mail";
import type { Utils } from "../../../../../../../utils";
import { ApiHelperModels } from "../../../../../../utils/shared-models/api-helper-models";

/**
 * OpenAPI schema of a JSON request body, in the format hono-openapi generates for
 * validated bodies. Routes that also accept multipart can't use a JSON validator,
 * so they declare their request body by hand with this.
 */
function toRequestBodySchema(schema: z.ZodType): OpenAPIV3_1.SchemaObject {
    const jsonSchema: Record<string, unknown> = z.toJSONSchema(schema, { io: "input" });
    delete jsonSchema.$schema;
    return jsonSchema as OpenAPIV3_1.SchemaObject;
}

export namespace MailsModel {

    export const EmailAddress = z.object({
        name: z.string().optional(),
        address: z.string()
    });

    export type EmailAddress = Utils.SameType<z.infer<typeof EmailAddress>, MailRessource.EmailAddress>;

    export const MailFlags = z.object({
        seen: z.boolean().optional(),
        answered: z.boolean().optional(),
        flagged: z.boolean().optional(),
        deleted: z.boolean().optional(),
        draft: z.boolean().optional(),
        recent: z.boolean().optional()
    });

    export type MailFlags = Utils.SameType<z.infer<typeof MailFlags>, MailRessource.MailFlags>;

    export const MailAttachment = z.object({
        id: z.number(),
        filename: z.string().optional(),
        contentType: z.string(),
        size: z.number(),
        contentId: z.string().optional(),
        contentDisposition: z.string().optional()
    });

    export type MailAttachment = Utils.SameType<z.infer<typeof MailAttachment>, MailRessource.MailAttachment>;

    export const MailBody = z.object({
        text: z.string().optional(),
        html: z.string().optional()
    });

    export type MailBody = Utils.SameType<z.infer<typeof MailBody>, MailRessource.MailBody>;

    
    export const Mail = z.object({

        uid: z.number().min(0),

        rawHeaders: z.record(z.string(), z.string()),
        rawFlags: z.array(z.string()),

        from: EmailAddress.optional(),
        to: z.array(EmailAddress),
        cc: z.array(EmailAddress),
        bcc: z.array(EmailAddress),

        subject: z.string().optional(),
        references: z.union([z.string(), z.array(z.string())]).optional(),
        date: z.number().optional(),
        flags: MailFlags.optional(),

        replyTo: z.array(EmailAddress).optional(),
        messageId: z.string().optional(),
        inReplyTo: z.string().optional(),
        
        priority: z.enum(["normal", "low", "high"]).optional(),

        encrypted: z.boolean().describe(
            "Whether the content is OpenPGP-encrypted. With PGP/MIME, the encrypted message is the attachment after the control part, which is the `application/pgp-encrypted` one that only holds `Version: 1`; otherwise it is in `body.text`."
        ),

        attachments: z.array(MailAttachment),
        body: MailBody
    });

    export type Mail = Utils.SameType<z.infer<typeof Mail>, MailRessource.IMail>;


    export const Param = z.object({
        mailUID: z.coerce.number()
    });
    
    export type Param = z.infer<typeof Param>;
}

export namespace MailsModel.GetByUID {
    
    export const Response = MailsModel.Mail;

    export type Response = z.infer<typeof Response>;
}

export namespace MailsModel.GetAll {

    export const Query = ApiHelperModels.ListAll.QueryWithSearch.extend({
        view: z.enum(["full", "summary"]).default("full").describe(
            "`summary`: `body` is only a short plain-text preview, attachment sizes of large mails are estimated. Much faster for lists."
        )
    });

    export type Query = z.infer<typeof Query>;

    export const Response = z.array(MailsModel.Mail);

    export type Response = z.infer<typeof Response>;
}

export namespace MailsModel.Create {

    /**
     * An ASCII-armored OpenPGP message and nothing else, so that readable text sent
     * here by mistake is rejected. PGP/MIME also requires it to be 7-bit.
     */
    const PgpMessage = z.string().regex(
        /^-----BEGIN PGP MESSAGE-----\r?\n[\t\r\n\x20-\x7E]+\n-----END PGP MESSAGE-----[\t\r\n ]*$/
    );

    export const MailBody = MailsModel.MailBody.extend({
        pgpMessage: PgpMessage.optional().describe(
            "The whole content, attachments included, as an ASCII-armored OpenPGP message encrypted by the client. The mail is stored and sent as PGP/MIME. Can't be combined with `text`, `html` or attachments."
        )
    }).refine(
        body => body.pgpMessage === undefined || (body.text === undefined && body.html === undefined),
        "pgpMessage can't be combined with text or html"
    );

    export type MailBody = z.infer<typeof MailBody>;

    export const Body = MailsModel.Mail.omit({
        uid: true,
        rawHeaders: true,
        rawFlags: true,
        encrypted: true,
        attachments: true,
        date: true
    }).extend({
        body: MailBody
    });

    export type Body = z.infer<typeof Body>;

    /** OpenAPI schema of the `application/json` body. */
    export const JsonSchema = toRequestBodySchema(Body);

    /**
     * `multipart/form-data` variant of {@link Body}, used when the mail carries
     * attachments. The mail itself is sent as a JSON string in the `mail` field;
     * each file is appended as a separate `attachments` entry.
     */
    export const MultipartSchema = {
        type: "object",
        properties: {
            mail: {
                type: "string",
                description: "The mail as a JSON string, using the same shape as the `application/json` body."
            },
            attachments: {
                type: "array",
                items: { type: "string", format: "binary" },
                description: "Files to attach. Repeat the field once per file."
            }
        },
        required: ["mail"]
    } satisfies OpenAPIV3_1.SchemaObject;

    export const Response = z.object({
        uid: z.number(),
        attachments: z.array(MailsModel.MailAttachment).describe("Attachments of the stored mail; their `id`s address the attachment routes")
    });

    export type Response = z.infer<typeof Response>;
}

export namespace MailsModel.Move {

    export const Body = z.object({
        targetMailbox: z.string().describe("The path of the target mailbox to move the mail to")
    });

    export type Body = z.infer<typeof Body>;

    export const Response = z.object({
        newUid: z.number().optional().describe("The new UID of the mail in the target mailbox, if available")
    });

    export type Response = z.infer<typeof Response>;
}

export namespace MailsModel.SetFlags {

    /** Only the provided flags are changed; `true` sets the flag, `false` clears it. */
    export const Body = MailsModel.MailFlags.omit({ recent: true });
    export type Body = z.infer<typeof Body>;

    export const Response = z.object({
        success: z.boolean(),
        flags: MailsModel.MailFlags.describe("The resulting flags after the update")
    });

    export type Response = z.infer<typeof Response>;
}

export namespace MailsModel.Update {

    // `\\Recent` is assigned by the IMAP server and must not be accepted as a
    // client update. Strictness prevents Zod from silently stripping it and
    // turning a recent-only request into a successful no-op.
    export const Body = MailsModel.Create.Body
        .omit({ flags: true })
        .partial()
        .extend({
            flags: MailsModel.SetFlags.Body.strict().optional(),
            removeAttachments: z.array(z.number().int().min(0)).optional()
                .describe("IDs of existing attachments to remove from the mail")
        });

    export type Body = z.infer<typeof Body>;

    /** OpenAPI schema of the `application/json` body. */
    export const JsonSchema = toRequestBodySchema(Body);

    /**
     * `multipart/form-data` variant of {@link Body}, used to add attachments. The
     * update itself is sent as a JSON string in the `mail` field; each new file is
     * appended as a separate `attachments` entry and added to the existing ones.
     */
    export const MultipartSchema = {
        type: "object",
        properties: {
            mail: {
                type: "string",
                description: "The update as a JSON string, using the same shape as the `application/json` body."
            },
            attachments: {
                type: "array",
                items: { type: "string", format: "binary" },
                description: "Files to add to the mail. Repeat the field once per file."
            }
        },
        required: ["mail"]
    } satisfies OpenAPIV3_1.SchemaObject;

    export const Response = z.object({
        success: z.boolean(),
        newUid: z.number().optional().describe("New UID if the mail was replaced (for content updates)"),
        attachments: z.array(MailsModel.MailAttachment).optional()
            .describe("Attachments of the replacement mail, when the mail was replaced")
    });

    export type Response = z.infer<typeof Response>;
}

export namespace MailsModel.Send {

    export const Body = z.object({
        moveToSent: z.boolean().default(true).describe("Whether to move the original mail to Sent folder after sending"),
        deleteOriginal: z.boolean().default(false).describe("Whether to delete the original mail after sending (only if moveToSent is false)")
    });

    export type Body = z.infer<typeof Body>;

    export const Response = z.object({
        messageId: z.string().optional().describe("The Message-ID of the sent mail"),
        savedToSent: z.boolean().describe("Whether the sent mail was filed in the account's Sent folder")
    });

    export type Response = z.infer<typeof Response>;
}

export namespace MailsModel.Delete {

    export const Query = z.object({
        permanent: z.coerce.boolean().default(false).describe("If true, permanently delete the mail. Otherwise, move to Trash.")
    });

    export type Query = z.infer<typeof Query>;

    export const Response = z.object({
        success: z.boolean()
    });

    export type Response = z.infer<typeof Response>;
}
