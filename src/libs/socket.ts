import { Server } from "socket.io";
import { Server as HttpServer } from "http";
import * as jwt from "jsonwebtoken";

let io: Server | null = null;

// Berapa koneksi aktif per user. Dihitung, bukan sekadar boolean, karena satu
// orang bisa membuka beberapa tab: menutup satu tab tidak berarti dia offline.
const connections = new Map<number, number>();

export const getOnlineUserIds = () => Array.from(connections.keys());
export const isUserOnline = (userId: number) => connections.has(userId);

export const roomOfConversation = (id: string) => `conversation:${id}`;
export const roomOfUser = (id: number) => `user:${id}`;

// Sengaja mengembalikan null, bukan melempar: kalau socket belum siap, REST
// tetap harus berhasil. Socket hanya kanal pemberitahuan, bukan jalur utama.
export const getIO = () => io;

export const emitToConversation = (conversationId: string, event: string, payload: unknown) => {
    io?.to(roomOfConversation(conversationId)).emit(event, payload);
};

export const emitToUser = (userId: number, event: string, payload: unknown) => {
    io?.to(roomOfUser(userId)).emit(event, payload);
};

export function initSocket(
    httpServer: HttpServer,
    isParticipant: (conversationId: string, userId: number) => Promise<boolean>,
    // Dilewatkan sebagai callback supaya libs tidak perlu mengimpor service,
    // yang akan membuat impor saling melingkar.
    touchLastSeen: (userId: number, at: Date) => Promise<void>
) {
    io = new Server(httpServer, {
        cors: {
            origin: "*",
            methods: ["GET", "POST"],
        },
        transports: ["websocket", "polling"],
    });

    io.use((socket, next) => {
        const token =
            (socket.handshake.auth as any)?.token ||
            (socket.handshake.headers.authorization || "").replace(/^Bearer /, "");

        if (!token) return next(new Error("Please login first!"));

        try {
            const verif = <any>jwt.verify(token, process.env.SECRET_KEY!);

            // Guard yang sama seperti AuthMiddleware: signupToken Google
            // ditandatangani SECRET_KEY yang sama tapi tidak memuat id user.
            if (!verif || typeof verif.id !== "number")
                return next(new Error("Token is not valid"));

            socket.data.userId = verif.id;
            return next();
        } catch (error) {
            return next(new Error("Token is not valid"));
        }
    });

    io.on("connection", (socket) => {
        const userId: number = socket.data.userId;

        // Room pribadi: dipakai untuk badge dan pembaruan daftar percakapan,
        // supaya user yang sedang di halaman lain tetap dapat pemberitahuan.
        socket.join(roomOfUser(userId));

        const before = connections.get(userId) || 0;
        connections.set(userId, before + 1);

        // Hanya koneksi pertama yang berarti "baru online".
        if (before === 0) {
            io?.emit("presence:update", { userId, isOnline: true, last_seen_at: null });
        }

        // Keadaan terkini dikirim sekali saat tersambung, supaya klien tidak
        // perlu menunggu ada perubahan dulu untuk tahu siapa yang online.
        socket.emit("presence:sync", { userIds: getOnlineUserIds() });

        socket.on("disconnect", async () => {
            const current = (connections.get(userId) || 1) - 1;

            if (current > 0) {
                connections.set(userId, current);
                return;
            }

            // Tab terakhir tertutup: baru dianggap benar-benar offline.
            connections.delete(userId);
            const at = new Date();

            try {
                await touchLastSeen(userId, at);
            } catch (error) {
                console.log("Gagal menyimpan last_seen_at:", error);
            }

            io?.emit("presence:update", { userId, isOnline: false, last_seen_at: at });
        });

        socket.on("chat:join", async ({ conversationId }: { conversationId: string }, ack) => {
            // Wajib diverifikasi ke database. Tanpa ini, siapa pun yang punya
            // token valid bisa menyadap percakapan orang lain hanya dengan
            // menebak id-nya.
            const allowed = await isParticipant(String(conversationId), userId);
            if (!allowed) return ack?.({ ok: false });

            socket.join(roomOfConversation(String(conversationId)));
            ack?.({ ok: true });
        });

        socket.on("chat:leave", ({ conversationId }: { conversationId: string }) => {
            socket.leave(roomOfConversation(String(conversationId)));
        });
    });

    return io;
}
