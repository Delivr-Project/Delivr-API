import { eq } from "drizzle-orm";
import { DB } from "../../db";
import type { DrizzleDB } from "../../db/utils";
import { randomBytes as crypto_randomBytes, timingSafeEqual as crypto_timingSafeEqual } from 'node:crypto';
import type { Context } from "hono";
import { Uint } from "low-level";
import { LCrypt } from "../../utils/crypto/lcrypt";
import type { UserAccountSettings } from "./shared-models/accountData";

export class AuthUtils {

    static async getUserRole(userID: number, tx: DrizzleDB = DB.instance()) {
        const user = tx.select().from(DB.Tables.users).where(eq(DB.Tables.users.id, userID)).get();
        if (!user) {
            return null;
        }
        return user.role;
    }

    static createRandomTokenID() {
        return crypto_randomBytes(32).toString('hex');
    }

    static createBaseToken() {
        return crypto_randomBytes(32).toString('hex');
    }

    static getFullToken(prefix: AuthHandler.TOKEN_PREFIX, tokenID: string, tokenBase: string) {
        return `${prefix}${tokenID}:${tokenBase}`;
    }

    static getTokenParts(fullToken: string) {
        const parts = fullToken.split(':') as [string, string];
        if (parts.length !== 2) {
            return null;
        }
        if (parts[0].startsWith(SessionHandler.SESSION_TOKEN_PREFIX)) {
            return {
                prefix: SessionHandler.SESSION_TOKEN_PREFIX,
                id: parts[0].substring(SessionHandler.SESSION_TOKEN_PREFIX.length),
                base: parts[1]
            } satisfies AuthHandler.TokenParts;
        } else if (parts[0].startsWith(APIKeyHandler.API_KEY_PREFIX)) {
            return {
                prefix: APIKeyHandler.API_KEY_PREFIX,
                id: parts[0].substring(APIKeyHandler.API_KEY_PREFIX.length),
                base: parts[1]
            } satisfies AuthHandler.TokenParts;
        } else {
            return null;
        }
    }

    /**
     * SHA3-256 (hex) of a token base, as `createSession` / `createApiKey` store it in `hashed_token`.
     * A fast hash is enough only because the base is 32 random bytes; passwords and other secrets a
     * person picks, or short codes, need `Bun.password` instead.
     */
    static digestTokenBase(tokenBase: string) {
        return LCrypt.sha256(Uint.from(tokenBase, "utf8")).toHex();
    }

    /**
     * @deprecated Use `digestTokenBase`. Still returns an argon2id hash (`Bun.password.hash`), as
     * before; `verifyHashedTokenBase` accepts it and the handlers convert such a row on first use.
     */
    static hashTokenBase(tokenBase: string) {
        return Bun.password.hash(tokenBase);
    }

    /**
     * Whether `hashedToken` is a legacy `Bun.password` hash (argon2id, `$argon2id$…`), as
     * `hashTokenBase` and versions before the SHA3-256 switch stored. The handlers rewrite such a
     * row to `digestTokenBase` the first time its token is used.
     */
    static isLegacyTokenHash(hashedToken: string) {
        return hashedToken.startsWith("$");
    }

    /** Whether `tokenBase` matches the stored `hashed_token` (SHA3-256, or a legacy hash). */
    static async verifyHashedTokenBase(tokenBase: string, hashedToken: string) {
        if (AuthUtils.isLegacyTokenHash(hashedToken)) {
            return await Bun.password.verify(tokenBase, hashedToken);
        }
        const presented = LCrypt.sha256(Uint.from(tokenBase, "utf8")).getRaw();
        const stored = Buffer.from(hashedToken, "hex");
        return stored.length === presented.length && crypto_timingSafeEqual(stored, presented);
    }

}

export class SessionHandler {

    static readonly SESSION_TOKEN_PREFIX = "dla_sess_";

    static async createSession(userID: number, tx: DrizzleDB = DB.instance()) {

        const tokenID = AuthUtils.createRandomTokenID();
        const tokenBase = AuthUtils.createBaseToken();

        const fullToken = AuthUtils.getFullToken(
            this.SESSION_TOKEN_PREFIX,
            tokenID,
            tokenBase
        );

        const result = await tx.insert(DB.Tables.sessions).values({
            id: tokenID,
            hashed_token: AuthUtils.digestTokenBase(tokenBase),
            user_id: userID,
            user_role: await AuthUtils.getUserRole(userID, tx) || "user",
            expires_at: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).getTime() // 7 days from now
        }).returning().get();

        return {
            token: fullToken,
            user_id: result.user_id,
            user_role: result.user_role,
            created_at: result.created_at,
            expires_at: result.expires_at
        } satisfies Omit<DB.Models.Session, 'id' | 'hashed_token'> & { token: string; };
    }

    static async getSession(tokenParts: AuthHandler.TokenParts, tx: DrizzleDB = DB.instance()) {

        if (!tokenParts.prefix.startsWith(this.SESSION_TOKEN_PREFIX)) {
            return null;
        }

        const session = tx.select().from(DB.Tables.sessions).where(
            eq(DB.Tables.sessions.id, tokenParts.id)
        ).get();
        if (!session) {
            return null;
        }

        if (!(await AuthUtils.verifyHashedTokenBase(tokenParts.base, session.hashed_token))) {
            return null;
        }

        if (AuthUtils.isLegacyTokenHash(session.hashed_token)) {
            session.hashed_token = AuthUtils.digestTokenBase(tokenParts.base);
            await tx.update(DB.Tables.sessions).set({
                hashed_token: session.hashed_token
            }).where(
                eq(DB.Tables.sessions.id, session.id)
            );
        }

        return session;
    }

    static async isValidSession(session: DB.Models.Session, tx: DrizzleDB = DB.instance()) {
        if (!session) {
            return false;
        }

        if (session.expires_at < Date.now()) {
            // Delete expired session
            await tx.delete(DB.Tables.sessions).where(eq(DB.Tables.sessions.id, session.id));

            return false;
        }

        return true;
    }

    static async inValidateAllSessionsForUser(userID: number, tx: DrizzleDB = DB.instance()) {
        await tx.delete(DB.Tables.sessions).where(eq(DB.Tables.sessions.user_id, userID));
    }

    static async inValidateSession(tokenID: string, tx: DrizzleDB = DB.instance()) {
        await tx.delete(DB.Tables.sessions).where(eq(DB.Tables.sessions.id, tokenID));
    }

    static async changeUserRoleInSessions(userID: number, newRole: UserAccountSettings.Role, tx: DrizzleDB = DB.instance()) {
        await tx.update(DB.Tables.sessions).set({
            user_role: newRole
        }).where(
            eq(DB.Tables.sessions.user_id, userID)
        )
    }

}

export class APIKeyHandler {

    static readonly API_KEY_PREFIX = "dla_apikey_";

    static async createApiKey(userID: number, description: string, expiresInDays?: number, tx: DrizzleDB = DB.instance()) {
        const expiresAt = expiresInDays ? new Date(Date.now() + expiresInDays * 24 * 60 * 60 * 1000).getTime() : null;

        const tokenID = AuthUtils.createRandomTokenID();
        const tokenBase = AuthUtils.createBaseToken();

        const fullToken = AuthUtils.getFullToken(
            this.API_KEY_PREFIX,
            tokenID,
            tokenBase
        );

        const result = await tx.insert(DB.Tables.apiKeys).values({
            id: tokenID,
            hashed_token: AuthUtils.digestTokenBase(tokenBase),
            user_id: userID,
            user_role: await AuthUtils.getUserRole(userID, tx) || "user",
            description: description,
            expires_at: expiresAt
        }).returning().get();

        return {
            token: fullToken,
            user_id: result.user_id,
            user_role: result.user_role,
            created_at: result.created_at,
            expires_at: result.expires_at,
            description: result.description,
        } satisfies Omit<DB.Models.ApiKey, 'id' | 'hashed_token'> & { token: string; };
    }

    static async getApiKey(tokenParts: AuthHandler.TokenParts, tx: DrizzleDB = DB.instance()) {

        if (!tokenParts.prefix.startsWith(this.API_KEY_PREFIX)) {
            return null;
        }

        const key = tx.select().from(DB.Tables.apiKeys).where(
            eq(DB.Tables.apiKeys.id, tokenParts.id)
        ).get();

        if (!key) {
            return null;
        }

        if (!(await AuthUtils.verifyHashedTokenBase(tokenParts.base, key.hashed_token))) {
            return null;
        }

        if (AuthUtils.isLegacyTokenHash(key.hashed_token)) {
            key.hashed_token = AuthUtils.digestTokenBase(tokenParts.base);
            await tx.update(DB.Tables.apiKeys).set({
                hashed_token: key.hashed_token
            }).where(
                eq(DB.Tables.apiKeys.id, key.id)
            );
        }

        return key;
    }

    static async isValidApiKey(key: Omit<DB.Models.ApiKey, 'id'>, tx: DrizzleDB = DB.instance()) {
        if (!key) {
            return false;
        }

        if (key.expires_at && key.expires_at < Date.now()) {
            return false;
        }

        return true;
    }

    static async deleteAllApiKeysForUser(userID: number, tx: DrizzleDB = DB.instance()) {
        await tx.delete(DB.Tables.apiKeys).where(eq(DB.Tables.apiKeys.user_id, userID));
    }

    static async deleteApiKey(apiKeyID: string, tx: DrizzleDB = DB.instance()) {
        await tx.delete(DB.Tables.apiKeys).where(eq(DB.Tables.apiKeys.id, apiKeyID));
    }

    static async changeUserRoleInApiKeys(userID: number, newRole: UserAccountSettings.Role, tx: DrizzleDB = DB.instance()) {
        await tx.update(DB.Tables.apiKeys).set({
            user_role: newRole
        }).where(
            eq(DB.Tables.apiKeys.user_id, userID)
        );
    }
}

export class AuthHandler {

    static async getTokenType(token: string) {
        if (token.startsWith(SessionHandler.SESSION_TOKEN_PREFIX)) {
            return 'session';
        } else if (token.startsWith(APIKeyHandler.API_KEY_PREFIX)) {
            return 'apiKey';
        } else {
            return 'unknown';
        }
    }

    static async getAuthContext(fullToken: string, tx: DrizzleDB = DB.instance()): Promise<AuthHandler.AuthContext | null> {

        const tokenParts = AuthUtils.getTokenParts(fullToken);
        if (!tokenParts) {
            return null;
        }

        switch (await this.getTokenType(fullToken)) {
            case 'session':

                const session = await SessionHandler.getSession(tokenParts, tx);
                if (!session) {
                    return null;
                }
                return {
                    type: 'session' as const,
                    ...session
                }
            case 'apiKey':
                const apiKey = await APIKeyHandler.getApiKey(tokenParts, tx);
                if (!apiKey) {
                    return null;
                }
                return {
                    type: 'apiKey' as const,
                    ...apiKey
                }
            default:
                return null;
        }

    }

    static async isValidAuthContext(authContext: AuthHandler.AuthContext, tx: DrizzleDB = DB.instance()): Promise<boolean> {
        switch (authContext.type) {
            case 'session':
                return await SessionHandler.isValidSession(authContext, tx);
            case 'apiKey':
                return await APIKeyHandler.isValidApiKey(authContext, tx);
            default:
                return false;
        }
    }

    static async invalidateAuthContext(authContext: AuthHandler.AuthContext, tx: DrizzleDB = DB.instance()): Promise<void> {
        switch (authContext.type) {
            case 'session':
                await SessionHandler.inValidateSession(authContext.id, tx);
                break;
            case 'apiKey':
                await APIKeyHandler.deleteApiKey(authContext.id, tx);
                break;
        }
    }

    static async invalidateAllAuthContextsForUser(userID: number, tx: DrizzleDB = DB.instance()): Promise<void> {
        return await Promise.all([
            SessionHandler.inValidateAllSessionsForUser(userID, tx),
            APIKeyHandler.deleteAllApiKeysForUser(userID, tx)
        ]).then(() => { return; });
    }

    static async changeUserRoleInAuthContexts(userID: number, newRole: UserAccountSettings.Role, tx: DrizzleDB = DB.instance()): Promise<void> {
        return await Promise.all([
            SessionHandler.changeUserRoleInSessions(userID, newRole, tx),
            APIKeyHandler.changeUserRoleInApiKeys(userID, newRole, tx)
        ]).then(() => { return; });
    }

}

export namespace AuthHandler {

    export type TOKEN_PREFIX = typeof SessionHandler.SESSION_TOKEN_PREFIX | typeof APIKeyHandler.API_KEY_PREFIX;

    export type AuthContext = SessionAuthContext | ApiKeyAuthContext;

    export interface UnauthenticatedAuthContext {
        readonly type: 'unauthenticated';
    }

    export interface SessionAuthContext extends DB.Models.Session {
        readonly type: 'session';
    }

    export interface ApiKeyAuthContext extends DB.Models.ApiKey {
        readonly type: 'apiKey';
    }

    export interface TokenParts {
        readonly prefix: TOKEN_PREFIX;
        readonly id: string;
        readonly base: string;
    }

}

export namespace AuthHandler.AuthContext {

    export function get(c: Context): AuthHandler.AuthContext {
        // @ts-ignore
        const authContext = c.get("authContext") as AuthHandler.AuthContext | undefined;
        if (!authContext) {
            throw new Error("Auth context not set in context");
        }
        return authContext;
    }

    export function getAsSession(c: Context): AuthHandler.SessionAuthContext {
        return AuthHandler.AuthContext.get(c) as AuthHandler.SessionAuthContext;
    }

    export function getAsApiKey(c: Context): AuthHandler.ApiKeyAuthContext {
        return AuthHandler.AuthContext.get(c) as AuthHandler.ApiKeyAuthContext;
    }

    export function set(c: Context, authContext: AuthHandler.AuthContext) {
        return c.set("authContext", authContext);
    }

}