import { Request, Response } from "express"
import { AppDataSource } from "../data-source"
import ResponseError from "../error/responseError"
import { emitToUser } from "../libs/socket"
import { getNotificationsSchema } from "../utils/validator/notificationValidator"

// Kunci pengelompokan. Follow dan like digabung per hari (zona WIB), like per
// thread/reply yang disukai: "A dan 3 lainnya menyukai thread Anda".
//
// Balasan sengaja tidak digabung: isi tiap balasan berbeda, dan justru isinya
// yang ingin dibaca, jadi kuncinya id barisnya sendiri.
//
// created_at bertipe timestamptz, jadi AT TIME ZONE langsung menghasilkan jam
// dinding WIB, dan batas harinya tengah malam WIB, bukan tengah malam UTC.
const GROUP_KEY = `
    CASE
        WHEN n.type = 'reply' THEN n.id::text
        ELSE n.type
            || ':' || COALESCE(n."replyId"::text, n."threadId"::text, '')
            || ':' || (n.created_at AT TIME ZONE 'Asia/Jakarta')::date
    END`

// Jumlah avatar yang ditampilkan per kelompok; sisanya cukup dihitung.
const MAX_ACTORS_SHOWN = 3

type GroupRow = {
    id: string
    type: string
    created_at: Date
    thread_id: string | null
    reply_id: string | null
    actor_count: number
    is_unread: boolean
    actor_ids: number[]
}

type ContentRow = { id: string; content: string | null; image: string | null; images: string[] | null }

const toPreview = (row?: ContentRow) =>
    row ? { id: row.id, content: row.content, image: row.images?.[0] || row.image || null } : null

export default new (class NotificationService {
    // Semua pembuat/penghapus notifikasi menelan error-nya sendiri: follow,
    // like, atau balasan yang sudah tersimpan tidak boleh ikut gagal hanya
    // karena notifikasinya gagal dibuat.
    private async write(sql: string, params: unknown[], isDelete = false) {
        try {
            const result = await AppDataSource.query(sql, params)
            // DELETE lewat AppDataSource.query() mengembalikan [rows, affected],
            // sedangkan INSERT ... RETURNING mengembalikan rows saja.
            const rows: Array<{ recipientId: number }> = isDelete ? result[0] : result
            new Set(rows.map((row) => row.recipientId)).forEach((recipientId) =>
                emitToUser(recipientId, "notification:changed", {})
            )
        } catch (error) {
            console.error("Notification error:", error)
        }
    }

    notifyFollow(actorId: number, recipientId: number) {
        return this.write(
            `INSERT INTO notifications (type, "recipientId", "actorId")
             SELECT 'follow', $2::int, $1::int
             WHERE $1::int <> $2::int
             ON CONFLICT DO NOTHING
             RETURNING "recipientId"`,
            [actorId, recipientId]
        )
    }

    removeFollow(actorId: number, recipientId: number) {
        return this.write(
            `DELETE FROM notifications
             WHERE type = 'follow' AND "actorId" = $1 AND "recipientId" = $2
             RETURNING "recipientId"`,
            [actorId, recipientId],
            true
        )
    }

    // Penerimanya dicari di query yang sama, sekaligus menyaring aksi pada
    // konten milik sendiri: menyukai atau membalas thread sendiri tidak
    // menghasilkan notifikasi.
    notifyThreadLike(actorId: number, threadId: string) {
        return this.write(
            `INSERT INTO notifications (type, "recipientId", "actorId", "threadId")
             SELECT 'like_thread', t."authorId", $1, t.id
             FROM threads t
             WHERE t.id = $2 AND t."authorId" IS NOT NULL AND t."authorId" <> $1
             ON CONFLICT DO NOTHING
             RETURNING "recipientId"`,
            [actorId, threadId]
        )
    }

    removeThreadLike(actorId: number, threadId: string) {
        return this.write(
            `DELETE FROM notifications
             WHERE type = 'like_thread' AND "actorId" = $1 AND "threadId" = $2
             RETURNING "recipientId"`,
            [actorId, threadId],
            true
        )
    }

    notifyReplyLike(actorId: number, replyId: string) {
        return this.write(
            `INSERT INTO notifications (type, "recipientId", "actorId", "threadId", "replyId")
             SELECT 'like_reply', r."authorId", $1, r."threadId", r.id
             FROM replies r
             WHERE r.id = $2 AND r."authorId" IS NOT NULL AND r."authorId" <> $1
             ON CONFLICT DO NOTHING
             RETURNING "recipientId"`,
            [actorId, replyId]
        )
    }

    removeReplyLike(actorId: number, replyId: string) {
        return this.write(
            `DELETE FROM notifications
             WHERE type = 'like_reply' AND "actorId" = $1 AND "replyId" = $2
             RETURNING "recipientId"`,
            [actorId, replyId],
            true
        )
    }

    // Menghapus balasan tidak perlu pasangan remove: FK replyId CASCADE.
    notifyReply(actorId: number, replyId: string) {
        return this.write(
            `INSERT INTO notifications (type, "recipientId", "actorId", "threadId", "replyId")
             SELECT 'reply', t."authorId", $1, t.id, r.id
             FROM replies r
             JOIN threads t ON t.id = r."threadId"
             WHERE r.id = $2 AND t."authorId" IS NOT NULL AND t."authorId" <> $1
             RETURNING "recipientId"`,
            [actorId, replyId]
        )
    }

    async getNotifications(req: Request, res: Response) {
        const userId: number = res.locals.session.id

        const { error, value } = getNotificationsSchema.validate(req.query)
        if (error) throw new ResponseError(400, error.message)

        const limit: number = value.limit

        // Id kelompok = id kejadian terbarunya. Uuid v7 berurutan waktu, jadi
        // perbandingan teksnya sekaligus menjadi kursor halaman.
        const groups: GroupRow[] = await AppDataSource.query(
            `WITH grouped AS (
                 SELECT MAX(n.id::text) AS id,
                        MIN(n.type) AS type,
                        MAX(n.created_at) AS created_at,
                        MAX(n."threadId"::text) AS thread_id,
                        MAX(n."replyId"::text) AS reply_id,
                        COUNT(DISTINCT n."actorId")::int AS actor_count,
                        BOOL_OR(n.read_at IS NULL) AS is_unread,
                        (ARRAY_AGG(n."actorId" ORDER BY n.id DESC))[1:10] AS actor_ids
                 FROM notifications n
                 WHERE n."recipientId" = $1
                 GROUP BY ${GROUP_KEY}
             )
             SELECT * FROM grouped
             WHERE $2::text IS NULL OR id < $2::text
             ORDER BY id DESC
             LIMIT $3`,
            [userId, value.before ?? null, limit + 1]
        )

        const hasMore = groups.length > limit
        const page = groups.slice(0, limit)

        const shownActors = new Map(
            page.map((group) => [
                group.id,
                Array.from(new Set(group.actor_ids)).slice(0, MAX_ACTORS_SHOWN),
            ])
        )
        const actorIds = Array.from(new Set(Array.from(shownActors.values()).flat()))
        const threadIds = page.map((group) => group.thread_id).filter(Boolean)
        const replyIds = page.map((group) => group.reply_id).filter(Boolean)

        // Satu query per jenis data untuk seluruh halaman, dijalankan bersamaan.
        const [users, threads, replies]: [any[], ContentRow[], ContentRow[]] = await Promise.all([
            actorIds.length
                ? AppDataSource.query(
                      `SELECT id, name, username, picture FROM users WHERE id = ANY($1::int[])`,
                      [actorIds]
                  )
                : [],
            threadIds.length
                ? AppDataSource.query(
                      `SELECT id, content, image, images FROM threads WHERE id = ANY($1::uuid[])`,
                      [threadIds]
                  )
                : [],
            replyIds.length
                ? AppDataSource.query(
                      `SELECT id, content, image, images FROM replies WHERE id = ANY($1::uuid[])`,
                      [replyIds]
                  )
                : [],
        ])

        const userById = new Map(users.map((user) => [user.id, user]))
        const threadById = new Map(threads.map((thread) => [thread.id, thread]))
        const replyById = new Map(replies.map((reply) => [reply.id, reply]))

        const data = page.map((group) => ({
            id: group.id,
            type: group.type,
            actors: shownActors.get(group.id)!.map((id) => userById.get(id)).filter(Boolean),
            actorCount: group.actor_count,
            isRead: !group.is_unread,
            created_at: group.created_at,
            thread: toPreview(group.thread_id ? threadById.get(group.thread_id) : undefined),
            reply: toPreview(group.reply_id ? replyById.get(group.reply_id) : undefined),
        }))

        return {
            message: "Success get notifications!",
            data,
            hasMore,
        }
    }

    // Dihitung per kelompok, bukan per kejadian, supaya angka di badge sama
    // dengan jumlah baris yang tampil sebagai belum dibaca.
    async getUnreadCount(req: Request, res: Response) {
        const userId: number = res.locals.session.id

        const rows = await AppDataSource.query(
            `SELECT COUNT(DISTINCT ${GROUP_KEY})::int AS unread
             FROM notifications n
             WHERE n."recipientId" = $1 AND n.read_at IS NULL`,
            [userId]
        )

        return {
            message: "Success get unread notifications!",
            unread: rows[0]?.unread ?? 0,
        }
    }

    async markAllAsRead(req: Request, res: Response) {
        const userId: number = res.locals.session.id

        await AppDataSource.query(
            `UPDATE notifications SET read_at = NOW()
             WHERE "recipientId" = $1 AND read_at IS NULL`,
            [userId]
        )

        // Tab lain milik user yang sama ikut menghapus badge-nya.
        emitToUser(userId, "notification:read", {})

        return { message: "Notifications marked as read!" }
    }
})()
