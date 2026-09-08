import { OAuth2Client, TokenPayload } from "google-auth-library";
import ResponseError from "../error/responseError";

let client: OAuth2Client | null = null;

function getClient(): OAuth2Client {
    const clientId = process.env.GOOGLE_CLIENT_ID;
    if (!clientId) throw new ResponseError(500, "GOOGLE_CLIENT_ID belum diset di environment server!");
    if (!client) client = new OAuth2Client(clientId);
    return client;
}

// Memverifikasi ID token yang dikirim frontend ke Google, lalu mengembalikan
// klaim akunnya. Verifikasi wajib di sisi server: data profil yang dikirim
// frontend tanpa token tidak boleh dipercaya.
export async function verifyGoogleToken(credential: string): Promise<TokenPayload> {
    let ticket;
    try {
        ticket = await getClient().verifyIdToken({
            idToken: credential,
            audience: process.env.GOOGLE_CLIENT_ID!,
        });
    } catch (error) {
        throw new ResponseError(401, "Token Google tidak valid atau sudah kedaluwarsa!");
    }

    const payload = ticket.getPayload();
    if (!payload?.sub || !payload.email) throw new ResponseError(401, "Token Google tidak memuat data akun!");
    if (!payload.email_verified) throw new ResponseError(401, "Email Google ini belum terverifikasi!");

    return payload;
}
