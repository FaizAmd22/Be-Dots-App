import { Request, Response } from "express"
import { Equal, In, Repository } from "typeorm"
import { AppDataSource } from "../data-source"
import { Conversation } from "../entities/Conversation"
import { ConversationParticipant } from "../entities/ConversationParticipant"
import { Message } from "../entities/Message"
import { User } from "../entities/User"
import ResponseError from "../error/responseError"
import cloudinary from "../libs/cloudinary"
import { emitToConversation, emitToUser, isUserOnline } from "../libs/socket"
import { MessageDeletion } from "../entities/MessageDeletion"
import {
    createConversationSchema,
    createMessageSchema,
    deleteMessagesSchema,
    forwardMessagesSchema,
} from "../utils/validator/chatValidator"

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export default new (class ChatService {
    private readonly conversationRepository: Repository<Conversation> = AppDataSource.getRepository(Conversation)
    private readonly participantRepository: Repository<ConversationParticipant> = AppDataSource.getRepository(ConversationParticipant)
    private readonly messageRepository: Repository<Message> = AppDataSource.getRepository(Message)
    private readonly userRepository: Repository<User> = AppDataSource.getRepository(User)
    private readonly deletionRepository: Repository<MessageDeletion> = AppDataSource.getRepository(MessageDeletion)


    // Penjaga utama fitur ini: tanpa pengecekan ini siapa pun yang menebak id
    // percakapan bisa membaca isi chat orang lain. Dipanggil di SETIAP endpoint
    // yang menyentuh satu percakapan, dan juga dari handler socket.
    async assertParticipant(conversationId: string, userId: number) {
        const count = await this.participantRepository.count({
            where: {
                conversation: Equal(conversationId),
                user: Equal(userId),
            },
        })

        if (!count) throw new ResponseError(403, "You are not a participant of this conversation!")
    }

    // Versi yang mengembalikan boolean, dipakai handler socket "chat:join".
    async isParticipant(conversationId: string, userId: number) {
        const count = await this.participantRepository.count({
            where: {
                conversation: Equal(conversationId),
                user: Equal(userId),
            },
        })
        return count > 0
    }

    // Memberi tahu semua peserta bahwa isi percakapan berubah, supaya daftar
    // percakapan dan badge unread mereka ikut diperbarui tanpa refresh.
    private async notifyParticipants(conversationId: string, event: string, payload: unknown) {
        const rows: Array<{ userId: number }> = await AppDataSource.query(
            `SELECT "userId" FROM conversation_participants WHERE "conversationId" = $1`,
            [conversationId]
        )
        rows.forEach((row) => emitToUser(row.userId, event, payload))
    }

    // Mengambil seluruh peserta sekaligus memverifikasi pemanggil ada di dalamnya.
    // Digabung jadi satu query karena keduanya butuh data yang sama, dan hasilnya
    // sekalian dipakai menghitung sampai mana pesan kita sudah dibaca orang lain.
    private async participantsAndReadCursor(conversationId: string, userId: number) {
        // Query mentah supaya hanya dua kolom yang diambil; memuat relasi user
        // penuh di sini sia-sia karena yang dibutuhkan cuma id dan batas bacanya.
        const participants: Array<{ userId: number; last_read_message_id: string | null }> =
            await AppDataSource.query(
                `SELECT "userId", last_read_message_id
                 FROM conversation_participants
                 WHERE "conversationId" = $1`,
                [conversationId]
            )

        const isParticipant = participants.some((participant) => participant.userId === userId)
        if (!isParticipant) throw new ResponseError(403, "You are not a participant of this conversation!")

        const others = participants.filter((participant) => participant.userId !== userId)

        // Centang dua baru muncul kalau SEMUA lawan bicara sudah membaca, jadi
        // yang dipakai batas terkecil. UUID v7 terurut menurut waktu, sehingga
        // perbandingan teks biasa sudah mencerminkan urutan pesan.
        const readCursor = others.length
            ? others.reduce<string | null>((lowest, participant) => {
                  const value = participant.last_read_message_id
                  if (!value) return null
                  if (lowest === null) return null
                  return value < lowest ? value : lowest
              }, "\uffff")
            : null

        return { participants, readCursor }
    }

    private shapeUser(user?: User) {
        if (!user) return null
        return {
            id: user.id,
            name: user.name,
            username: user.username,
            picture: user.picture,
            isOnline: isUserOnline(user.id),
            last_seen_at: user.last_seen_at || null,
        }
    }

    // readCursor = id pesan terakhir yang sudah dibaca semua lawan bicara.
    // isRead hanya bermakna untuk pesan kita sendiri; pesan orang lain selalu false.
    private shapeMessage(message: Message, readCursor: string | null = null, myId = 0) {
        const isMine = message.sender?.id === myId

        return {
            id: message.id,
            content: message.content || null,
            images: message.images || (message.image ? [message.image] : []),
            // Dipertahankan supaya kode lama yang membaca satu gambar tetap jalan.
            image: message.image || null,
            client_id: message.client_id || null,
            is_forwarded: message.is_forwarded || false,
            created_at: message.created_at,
            isRead: isMine && readCursor !== null && message.id <= readCursor,
            sender: this.shapeUser(message.sender),
        }
    }

    // Bentuk kanonik supaya pasangan (a,b) dan (b,a) menghasilkan kunci yang sama.
    private dmKey(a: number, b: number) {
        return `${Math.min(a, b)}:${Math.max(a, b)}`
    }

    async getConversations(req: Request, res: Response) {
        try {
            const userId: number = res.locals.session.id

            // Ketiga query hanya butuh id user, jadi dijalankan bersamaan.
            // Sebelumnya pesan terakhir dan unread menunggu daftar percakapan
            // selesai lebih dulu karena memakai daftar id-nya — dua perjalanan
            // ke database berturut-turut.
            const [conversations, lastMessageRows, unreadRows] = await Promise.all([
                this.conversationRepository
                    .createQueryBuilder("conversation")
                    .leftJoinAndSelect("conversation.participants", "participant")
                    .leftJoinAndSelect("participant.user", "user")
                    .where(
                        `conversation.id IN (
                            SELECT p."conversationId" FROM conversation_participants p WHERE p."userId" = :userId
                         )`,
                        { userId }
                    )
                    .orderBy("conversation.last_message_at", "DESC")
                    .getMany(),
                // DISTINCT ON: satu query untuk pesan terakhir semua percakapan.
                AppDataSource.query(
                    `SELECT DISTINCT ON (m."conversationId")
                            m."conversationId", m.id, m.content, m.image, m.created_at, m."senderId"
                     FROM messages m
                     WHERE m."conversationId" IN (
                           SELECT p."conversationId" FROM conversation_participants p WHERE p."userId" = $1
                       )
                       AND NOT EXISTS (
                           SELECT 1 FROM message_deletions d
                           WHERE d."messageId" = m.id AND d."userId" = $1
                       )
                     ORDER BY m."conversationId", m.id DESC`,
                    [userId]
                ),
                AppDataSource.query(
                    `SELECT p."conversationId", COUNT(m.id)::int AS unread
                     FROM conversation_participants p
                     LEFT JOIN messages m
                            ON m."conversationId" = p."conversationId"
                           AND m."senderId" <> $1
                           AND (p.last_read_message_id IS NULL OR m.id > p.last_read_message_id)
                           AND NOT EXISTS (
                               SELECT 1 FROM message_deletions d
                               WHERE d."messageId" = m.id AND d."userId" = $1
                           )
                     WHERE p."userId" = $1
                     GROUP BY p."conversationId"`,
                    [userId]
                ),
            ])

            if (!conversations.length) {
                return { message: "Success getting all conversation!", data: [] }
            }

            const lastMessageByConversation = new Map<string, any>(
                lastMessageRows.map((row: any) => [String(row.conversationId), row])
            )
            const unreadByConversation = new Map<string, number>(
                unreadRows.map((row: any) => [String(row.conversationId), Number(row.unread)])
            )

            const datas = conversations.map((conversation) => {
                const lastMessage = lastMessageByConversation.get(conversation.id)

                // Batas baca lawan bicara dihitung dari data peserta yang sudah
                // ikut terambil di query di atas, jadi tidak ada query tambahan.
                const others = (conversation.participants || []).filter(
                    (participant) => participant.user?.id !== userId
                )
                const readCursor = others.length
                    ? others.reduce<string | null>((lowest, participant) => {
                          const value = participant.last_read_message_id
                          if (!value || lowest === null) return null
                          return value < lowest ? value : lowest
                      }, "￿")
                    : null

                return {
                    id: conversation.id,
                    is_group: conversation.is_group,
                    name: conversation.name || null,
                    created_at: conversation.created_at,
                    last_message_at: conversation.last_message_at,
                    unreadCount: unreadByConversation.get(conversation.id) || 0,
                    participants: (conversation.participants || [])
                        .map((participant) => this.shapeUser(participant.user))
                        .filter((participant) => participant !== null),
                    lastMessage: lastMessage
                        ? {
                              id: lastMessage.id,
                              content: lastMessage.content || null,
                              image: lastMessage.image || null,
                              created_at: lastMessage.created_at,
                              senderId: lastMessage.senderId,
                              // Supaya status baca terlihat langsung di daftar,
                              // tanpa perlu membuka percakapannya.
                              isRead:
                                  Number(lastMessage.senderId) === userId &&
                                  readCursor !== null &&
                                  String(lastMessage.id) <= readCursor,
                          }
                        : null,
                }
            })

            return {
                message: "Success getting all conversation!",
                data: datas,
            }
        } catch (error: any) {
            if (error instanceof ResponseError) throw error
            throw new ResponseError(500, error.message || "Something error while getting conversation!")
        }
    }

    async createConversation(req: Request, res: Response) {
        try {
            const userId: number = res.locals.session.id

            const { error, value } = createConversationSchema.validate(req.body)
            if (error) throw new ResponseError(400, error.details[0].message)

            // Buang duplikat dan diri sendiri; pembuatnya selalu ikut jadi peserta.
            const otherIds: number[] = Array.from(new Set<number>(value.participantIds)).filter(
                (id) => id !== userId
            )
            if (!otherIds.length) throw new ResponseError(400, "You can't start a conversation with yourself!")

            const users = await this.userRepository.find({ where: { id: In(otherIds) } })
            if (users.length !== otherIds.length) throw new ResponseError(404, "Some users were not found!")

            const isGroup = otherIds.length > 1
            if (isGroup && !value.name) throw new ResponseError(400, "Group conversation needs a name!")

            const dmKey = isGroup ? undefined : this.dmKey(userId, otherIds[0])

            // DM yang sama tidak dibuat dua kali: kalau sudah ada, pakai yang lama.
            if (dmKey) {
                const existing = await this.conversationRepository.findOne({ where: { dm_key: dmKey } })
                if (existing) {
                    return {
                        message: "Conversation already exists!",
                        data: { id: existing.id, is_group: false, name: null },
                    }
                }
            }

            const conversation = this.conversationRepository.create({
                is_group: isGroup,
                name: isGroup ? value.name : undefined,
                dm_key: dmKey,
                created_by: { id: userId } as User,
            })

            try {
                await this.conversationRepository.save(conversation)
            } catch (saveError: any) {
                // Balapan dengan request lain yang membuat DM sama (double-click atau
                // dua tab). Yang menangkapnya constraint unik dm_key; di sini tinggal
                // memakai percakapan yang terlanjur dibuat duluan.
                if (saveError?.code !== "23505" || !dmKey) throw saveError

                const raced = await this.conversationRepository.findOne({ where: { dm_key: dmKey } })
                if (!raced) throw saveError

                return {
                    message: "Conversation already exists!",
                    data: { id: raced.id, is_group: false, name: null },
                }
            }

            const participants = [userId, ...otherIds].map((id) =>
                this.participantRepository.create({
                    conversation: { id: conversation.id } as Conversation,
                    user: { id } as User,
                })
            )
            await this.participantRepository.save(participants)

            return {
                message: "Conversation created!",
                data: {
                    id: conversation.id,
                    is_group: conversation.is_group,
                    name: conversation.name || null,
                },
            }
        } catch (error: any) {
            if (error instanceof ResponseError) throw error
            throw new ResponseError(500, error.message || "Something error while creating conversation!")
        }
    }

    async getMessages(req: Request, res: Response) {
        try {
            const userId: number = res.locals.session.id
            const conversationId = req.params.id
            if (!UUID_PATTERN.test(conversationId))
                throw new ResponseError(404, "Conversation not found!")

            const limit = Math.min(parseInt(req.query.limit as string, 10) || 30, 100)

            // Id pesan kini UUID, jadi kursor tidak boleh diurai sebagai angka:
            // parseInt("01a084ec-...") menghasilkan 1 dan paginasi jadi rusak.
            const before = typeof req.query.before === "string" ? req.query.before : undefined
            if (before !== undefined && !UUID_PATTERN.test(before))
                throw new ResponseError(400, "Invalid cursor!")

            const query = this.messageRepository
                .createQueryBuilder("message")
                .leftJoinAndSelect("message.sender", "sender")
                .where("message.conversation = :conversationId", { conversationId })

            // Paginasi mundur: ambil pesan yang lebih lama dari yang sudah tampil.
            if (before) query.andWhere("message.id < :before", { before })

            // Pesan yang dihapus "untuk saya" tidak ikut ditampilkan.
            query.andWhere(
                `NOT EXISTS (
                    SELECT 1 FROM message_deletions d
                    WHERE d."messageId" = message.id AND d."userId" = :userId
                 )`,
                { userId }
            )

            // Pengecekan keanggotaan dan pengambilan pesan dijalankan bersamaan
            // supaya membuka percakapan hanya menunggu satu round trip.
            //
            // Aman: kalau pemanggil bukan peserta, participantsAndReadCursor
            // melempar 403 sehingga Promise.all ikut gagal dan pesan yang
            // terlanjur terambil tidak pernah sampai ke response.
            const [{ readCursor }, response] = await Promise.all([
                this.participantsAndReadCursor(conversationId, userId),
                // Diurutkan dengan id, bukan created_at, karena dua pesan bisa
                // punya timestamp yang sama persis.
                //
                // limit(), bukan take(): take() yang digabung join membuat TypeORM
                // menjalankan satu query DISTINCT tambahan. Aman di sini karena
                // sender adalah ManyToOne, jadi satu baris per pesan.
                //
                // Diambil satu lebih banyak dari yang diminta hanya untuk tahu
                // apakah masih ada pesan yang lebih lama, tanpa request kosong.
                query.orderBy("message.id", "DESC").limit(limit + 1).getMany(),
            ])

            const hasMore = response.length > limit
            const page = response.slice(0, limit)

            return {
                message: "Success getting messages!",
                hasMore,
                // Batas baca lawan bicara saat ini. Klien menyimpannya supaya pesan
                // yang tiba belakangan (lewat socket atau respons POST yang telat)
                // langsung tampil dengan centang yang benar.
                readCursor,
                // Dibalik supaya urut lama ke baru, siap ditampilkan apa adanya.
                data: page.reverse().map((item) => this.shapeMessage(item, readCursor, userId)),
            }
        } catch (error: any) {
            if (error instanceof ResponseError) throw error
            throw new ResponseError(500, error.message || "Something error while getting messages!")
        }
    }

    async createMessage(req: Request, res: Response) {
        try {
            const userId: number = res.locals.session.id
            const conversationId = req.params.id
            if (!UUID_PATTERN.test(conversationId))
                throw new ResponseError(404, "Conversation not found!")

            const files = (req.files as Express.Multer.File[]) || []

            const { error, value } = createMessageSchema.validate({
                content: req.body.content,
                client_id: req.body.client_id,
            })
            if (error) throw new ResponseError(400, error.details[0].message)

            if (!value.content && !files.length)
                throw new ResponseError(400, "Message can't be empty!")

            // Keanggotaan dicek terpisah HANYA kalau ada gambar, dan sebelum
            // mengunggah: orang luar tidak boleh bisa membuat server mengunggah
            // ke Cloudinary. Untuk pesan teks, pengecekannya sudah ikut di dalam
            // query INSERT di bawah, jadi tidak perlu perjalanan tambahan.
            let images: string[] = []
            if (files.length) {
                await this.assertParticipant(conversationId, userId)
                images = await cloudinary.destinations(files.map((file) => file.filename))
            }

            // Semuanya dalam SATU perjalanan ke database. Sebelumnya ada empat
            // yang berderet: cek keanggotaan + data pengirim, INSERT, dua UPDATE,
            // lalu SELECT peserta untuk notifikasi. Dengan database terkelola yang
            // letaknya jauh dari server, jumlah perjalanan inilah yang terasa,
            // bukan berat query-nya.
            //
            // - INSERT hanya terjadi kalau pengirim memang peserta (WHERE EXISTS).
            // - Kedua UPDATE hanya jalan kalau INSERT-nya terjadi. CTE yang
            //   mengubah data selalu dieksekusi walau hasilnya tidak dibaca.
            // - Data pengirim dan daftar peserta ikut dikembalikan, untuk bentuk
            //   response dan tujuan notifikasi socket.
            //
            // Tiap parameter diberi tipe eksplisit: di dalam INSERT ... SELECT,
            // parameter tanpa tipe dianggap text, dan text tidak otomatis
            // dikonversi ke uuid.
            const rows: any[] = await AppDataSource.query(
                `WITH inserted AS (
                     INSERT INTO messages ("conversationId", "senderId", content, client_id, images, image)
                     SELECT $1::uuid, $2::int, $3::varchar, $4::varchar, $5::text[], $6::varchar
                     WHERE EXISTS (
                         SELECT 1 FROM conversation_participants
                         WHERE "conversationId" = $1::uuid AND "userId" = $2::int
                     )
                     RETURNING id, content, image, images, client_id, is_forwarded, created_at
                 ),
                 touch_conversation AS (
                     UPDATE conversations SET last_message_at = NOW()
                     WHERE id = $1::uuid AND EXISTS (SELECT 1 FROM inserted)
                 ),
                 sender_read AS (
                     UPDATE conversation_participants
                     SET last_read_message_id = (SELECT id FROM inserted)
                     WHERE "conversationId" = $1::uuid AND "userId" = $2::int
                       AND EXISTS (SELECT 1 FROM inserted)
                 )
                 SELECT i.*,
                        u.name AS sender_name,
                        u.username AS sender_username,
                        u.picture AS sender_picture,
                        u.last_seen_at AS sender_last_seen_at,
                        ARRAY(
                            SELECT p."userId" FROM conversation_participants p
                            WHERE p."conversationId" = $1::uuid
                        ) AS participant_ids
                 FROM inserted i
                 JOIN users u ON u.id = $2::int`,
                [
                    conversationId,
                    userId,
                    value.content || null,
                    value.client_id || null,
                    images.length ? images : null,
                    // Gambar pertama tetap disimpan di kolom lama.
                    images[0] || null,
                ]
            )

            const row = rows[0]
            if (!row) throw new ResponseError(403, "You are not a participant of this conversation!")

            const shaped = this.shapeMessage(
                {
                    id: row.id,
                    content: row.content,
                    image: row.image,
                    images: row.images,
                    client_id: row.client_id,
                    is_forwarded: row.is_forwarded,
                    created_at: row.created_at,
                    sender: {
                        id: userId,
                        name: row.sender_name,
                        username: row.sender_username,
                        picture: row.sender_picture,
                        last_seen_at: row.sender_last_seen_at,
                    } as User,
                } as Message,
                null,
                userId
            )

            // Pengirim TIDAK dikecualikan: dia bisa membuka dua tab, dan tab
            // lainnya harus ikut menerima. Duplikat dicegah di klien lewat client_id.
            emitToConversation(conversationId, "chat:message", {
                conversationId,
                message: shaped,
            })

            // Daftar peserta sudah ikut terambil di query di atas, jadi tidak
            // perlu query lagi seperti di notifyParticipants.
            const participantIds: number[] = row.participant_ids || []
            participantIds.forEach((id) =>
                emitToUser(id, "chat:conversation-updated", { conversationId })
            )

            return {
                message: "Message sent!",
                // Pesan yang baru dikirim pasti belum dibaca siapa pun.
                data: shaped,
            }
        } catch (error: any) {
            if (error instanceof ResponseError) throw error
            throw new ResponseError(500, error.message || "Something error while sending message!")
        }
    }

    async markAsRead(req: Request, res: Response) {
        try {
            const userId: number = res.locals.session.id
            const conversationId = req.params.id
            if (!UUID_PATTERN.test(conversationId))
                throw new ResponseError(404, "Conversation not found!")

            // Satu query untuk semuanya: cari pesan terakhir, simpan sebagai batas
            // baca, lalu kembalikan batas baca SEMUA peserta. Sekaligus jadi
            // pengecekan keanggotaan — hasilnya kosong kalau pemanggil bukan peserta.
            //
            // GREATEST, bukan langsung pesan terakhir: kalau pesan terakhir baru
            // dihapus untuk semua, batas baca tidak boleh mundur, karena centang
            // dua di layar lawan bicara akan kembali jadi satu.
            //
            // Tabelnya di-JOIN dengan dirinya sendiri ("previous") untuk membaca
            // nilai SEBELUM diubah; dari situ diketahui apakah batasnya benar-benar
            // maju. MAX() tidak tersedia untuk uuid, jadi pesan terakhir diambil
            // lewat pengurutan (UUID v7 terurut menurut waktu).
            const rows: Array<{ userId: number; last_read_message_id: string | null; changed: boolean }> =
                await AppDataSource.query(
                    `WITH latest AS (
                         SELECT m.id FROM messages m
                         WHERE m."conversationId" = $1::uuid
                         ORDER BY m.id DESC LIMIT 1
                     ),
                     updated AS (
                         UPDATE conversation_participants p
                            SET last_read_message_id = GREATEST((SELECT id FROM latest), previous.last_read_message_id)
                           FROM conversation_participants previous
                          WHERE previous.id = p.id
                            AND p."conversationId" = $1::uuid
                            AND p."userId" = $2::int
                         RETURNING p."userId",
                                   p.last_read_message_id,
                                   p.last_read_message_id IS DISTINCT FROM previous.last_read_message_id AS changed
                     )
                     SELECT "userId", last_read_message_id, changed FROM updated
                     UNION ALL
                     SELECT p."userId", p.last_read_message_id, false
                       FROM conversation_participants p
                      WHERE p."conversationId" = $1::uuid
                        AND p."userId" <> $2::int
                        AND EXISTS (SELECT 1 FROM updated)`,
                    [conversationId, userId]
                )

            const mine = rows.find((row) => row.userId === userId)
            if (!mine) throw new ResponseError(403, "You are not a participant of this conversation!")

            // Batas baca semua peserta, bukan hanya milik pembaca: di grup, centang
            // dua baru muncul kalau SEMUA lawan bicara sudah membaca, dan tiap
            // klien menghitung sendiri siapa "lawan bicara"-nya.
            const reads = rows.map((row) => ({
                userId: row.userId,
                last_read_message_id: row.last_read_message_id,
            }))

            // Hanya dikirim kalau batasnya benar-benar maju. Tanpa ini, setiap kali
            // percakapan dibuka ulang, semua peserta ikut menerima event padahal
            // tidak ada yang berubah.
            //
            // Dikirim ke room pribadi tiap peserta, bukan room percakapan: centang
            // di DAFTAR percakapan juga harus berubah walau pengirimnya sedang
            // tidak membuka ruang chat ini. Tab lain milik pembaca sendiri ikut
            // menerima, supaya badge unread di sana ikut hilang.
            if (mine.changed) {
                const payload = { conversationId, userId, reads }
                reads.forEach((read) => emitToUser(read.userId, "chat:read", payload))
            }

            return { message: "Conversation marked as read!", data: { reads } }
        } catch (error: any) {
            if (error instanceof ResponseError) throw error
            throw new ResponseError(500, error.message || "Something error while marking conversation as read!")
        }
    }


    async deleteMessages(req: Request, res: Response) {
        try {
            const userId: number = res.locals.session.id
            const conversationId = req.params.id
            if (!UUID_PATTERN.test(conversationId))
                throw new ResponseError(404, "Conversation not found!")

            await this.assertParticipant(conversationId, userId)

            const { error, value } = deleteMessagesSchema.validate(req.body)
            if (error) throw new ResponseError(400, error.details[0].message)

            // Hanya pesan yang benar-benar ada di percakapan ini yang boleh disentuh,
            // supaya id dari percakapan lain tidak bisa diselipkan.
            const messages = await this.messageRepository.find({
                where: { id: In(value.messageIds), conversation: Equal(conversationId) },
                relations: { sender: true },
            })
            if (!messages.length) throw new ResponseError(404, "Messages not found!")

            if (value.scope === "everyone") {
                // Hapus permanen hanya untuk pesan sendiri, mengikuti aturan yang
                // sama seperti menghapus thread dan reply.
                const mine = messages.filter((message) => message.sender?.id === userId)
                if (!mine.length)
                    throw new ResponseError(403, "You can only delete your own messages for everyone!")

                const deletedIds = mine.map((message) => message.id)
                await this.messageRepository.delete({ id: In(deletedIds) })

                emitToConversation(conversationId, "chat:messages-deleted", {
                    conversationId,
                    messageIds: deletedIds,
                })
                await this.notifyParticipants(conversationId, "chat:conversation-updated", {
                    conversationId,
                })

                return {
                    message: "Messages deleted!",
                    data: { deleted: mine.map((message) => message.id), scope: "everyone" },
                }
            }

            // scope "me": pesan siapa pun boleh disembunyikan, tapi hanya bagi diri sendiri.
            const rows = messages.map((message) =>
                this.deletionRepository.create({
                    message: { id: message.id } as Message,
                    user: { id: userId } as User,
                })
            )
            // orIgnore: menyembunyikan pesan yang sama dua kali tidak dianggap galat.
            await this.deletionRepository
                .createQueryBuilder()
                .insert()
                .values(rows)
                .orIgnore()
                .execute()

            return {
                message: "Messages hidden!",
                data: { deleted: messages.map((message) => message.id), scope: "me" },
            }
        } catch (error: any) {
            if (error instanceof ResponseError) throw error
            throw new ResponseError(500, error.message || "Something error while deleting messages!")
        }
    }

    async forwardMessages(req: Request, res: Response) {
        try {
            const userId: number = res.locals.session.id

            const { error, value } = forwardMessagesSchema.validate(req.body)
            if (error) throw new ResponseError(400, error.details[0].message)

            const sources = await this.messageRepository.find({
                where: { id: In(value.messageIds) },
                relations: { conversation: true },
                order: { id: "ASC" },
            })
            if (!sources.length) throw new ResponseError(404, "Messages not found!")

            // Hanya boleh meneruskan pesan dari percakapan yang memang kita ikuti.
            const sourceIds = Array.from(
                new Set(sources.map((message) => message.conversation?.id).filter(Boolean))
            ) as string[]
            await Promise.all(sourceIds.map((id) => this.assertParticipant(id, userId)))

            // Tujuan berupa user diubah menjadi DM: dipakai yang sudah ada, atau dibuat baru.
            const targetIds: string[] = [...value.conversationIds]

            for (const targetUserId of value.userIds as number[]) {
                if (targetUserId === userId) continue
                targetIds.push(await this.findOrCreateDm(userId, targetUserId))
            }

            const uniqueTargets = Array.from(new Set(targetIds))
            if (!uniqueTargets.length) throw new ResponseError(400, "Pilih minimal satu tujuan!")

            // Tujuan berupa percakapan juga harus percakapan yang kita ikuti.
            await Promise.all(uniqueTargets.map((id) => this.assertParticipant(id, userId)))

            const now = new Date()
            for (const targetId of uniqueTargets) {
                const copies = sources.map((source) =>
                    this.messageRepository.create({
                        conversation: { id: targetId } as Conversation,
                        sender: { id: userId } as User,
                        content: source.content,
                        images: source.images,
                        image: source.image,
                        // Salinan hasil forward selalu ditandai, termasuk kalau
                        // sumbernya sendiri sudah pernah diteruskan.
                        is_forwarded: true,
                    })
                )
                await this.messageRepository.insert(copies)

                await this.conversationRepository.update(targetId, { last_message_at: now })

                // Tujuan forward diperlakukan sama seperti pesan baru biasa.
                emitToConversation(targetId, "chat:message", { conversationId: targetId })
                await this.notifyParticipants(targetId, "chat:conversation-updated", {
                    conversationId: targetId,
                })
            }

            return {
                message: "Messages forwarded!",
                data: { conversationIds: uniqueTargets, count: sources.length },
            }
        } catch (error: any) {
            if (error instanceof ResponseError) throw error
            throw new ResponseError(500, error.message || "Something error while forwarding messages!")
        }
    }

    // Dipakai bersama oleh createConversation dan forward.
    private async findOrCreateDm(userId: number, otherId: number): Promise<string> {
        const key = this.dmKey(userId, otherId)

        const existing = await this.conversationRepository.findOne({ where: { dm_key: key } })
        if (existing) return existing.id

        const conversation = this.conversationRepository.create({
            is_group: false,
            dm_key: key,
            created_by: { id: userId } as User,
        })

        try {
            await this.conversationRepository.save(conversation)
        } catch (saveError: any) {
            if (saveError?.code !== "23505") throw saveError
            const raced = await this.conversationRepository.findOne({ where: { dm_key: key } })
            if (!raced) throw saveError
            return raced.id
        }

        await this.participantRepository.save([
            this.participantRepository.create({
                conversation: { id: conversation.id } as Conversation,
                user: { id: userId } as User,
            }),
            this.participantRepository.create({
                conversation: { id: conversation.id } as Conversation,
                user: { id: otherId } as User,
            }),
        ])

        return conversation.id
    }

    async getUnreadCount(req: Request, res: Response) {
        try {
            const userId: number = res.locals.session.id

            const rows = await AppDataSource.query(
                `SELECT COUNT(m.id)::int AS unread
                 FROM conversation_participants p
                 JOIN messages m
                        ON m."conversationId" = p."conversationId"
                       AND m."senderId" <> $1
                       AND (p.last_read_message_id IS NULL OR m.id > p.last_read_message_id)
                       AND NOT EXISTS (
                           SELECT 1 FROM message_deletions d
                           WHERE d."messageId" = m.id AND d."userId" = $1
                       )
                 WHERE p."userId" = $1`,
                [userId]
            )

            return {
                message: "Success getting unread count!",
                data: { unread: Number(rows[0]?.unread) || 0 },
            }
        } catch (error: any) {
            if (error instanceof ResponseError) throw error
            throw new ResponseError(500, error.message || "Something error while getting unread count!")
        }
    }
})
