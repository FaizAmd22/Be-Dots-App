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

            // Verifikasi keanggotaan dan pengambilan data pengirim dijalankan
            // bersamaan — keduanya tidak saling bergantung. Data pengirim diambil
            // di sini supaya nanti tidak perlu query ulang setelah pesan disimpan.
            const [, sender] = await Promise.all([
                this.assertParticipant(conversationId, userId),
                this.userRepository.findOne({ where: { id: userId } }),
            ])

            const files = (req.files as Express.Multer.File[]) || []

            const { error, value } = createMessageSchema.validate({
                content: req.body.content,
                client_id: req.body.client_id,
            })
            if (error) throw new ResponseError(400, error.details[0].message)

            if (!value.content && !files.length)
                throw new ResponseError(400, "Message can't be empty!")

            const images = files.length
                ? await cloudinary.destinations(files.map((file) => file.filename))
                : []

            const message = this.messageRepository.create({
                conversation: { id: conversationId } as Conversation,
                sender: { id: userId } as User,
                content: value.content || undefined,
                client_id: value.client_id || undefined,
                images: images.length ? images : undefined,
                // Gambar pertama tetap disimpan di kolom lama.
                image: images[0],
            })

            // insert(), bukan save(): save() membungkus INSERT dalam
            // START TRANSACTION / COMMIT sehingga butuh tiga perjalanan ke
            // database untuk menyimpan satu baris.
            const inserted = await this.messageRepository.insert(message)
            message.id = inserted.identifiers[0].id
            message.created_at = inserted.generatedMaps[0]?.created_at || new Date()

            // Dua pembaruan ini tidak saling bergantung, jadi dijalankan bersamaan:
            // urutan daftar percakapan, dan penanda bahwa pengirim otomatis sudah
            // membaca pesannya sendiri.
            await Promise.all([
                this.conversationRepository.update(conversationId, { last_message_at: new Date() }),
                this.participantRepository.update(
                    { conversation: Equal(conversationId), user: Equal(userId) },
                    { last_read_message_id: message.id }
                ),
            ])

            message.sender = sender || undefined
            const shaped = this.shapeMessage(message, null, userId)

            // Pengirim TIDAK dikecualikan: dia bisa membuka dua tab, dan tab
            // lainnya harus ikut menerima. Duplikat dicegah di klien lewat client_id.
            emitToConversation(conversationId, "chat:message", {
                conversationId,
                message: shaped,
            })
            await this.notifyParticipants(conversationId, "chat:conversation-updated", {
                conversationId,
            })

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
            // baca, sekaligus jadi pengecekan keanggotaan — baris hanya ter-update
            // kalau pemanggil memang peserta percakapan ini.
            // query() untuk UPDATE mengembalikan [rows, affected]; yang menandakan
            // ada tidaknya baris terpengaruh adalah elemen kedua, bukan panjang
            // arraynya — panjangnya selalu 2.
            const [, affected] = await AppDataSource.query(
                `UPDATE conversation_participants p
                    SET last_read_message_id = COALESCE(
                        -- MAX() tidak tersedia untuk tipe uuid, jadi diambil
                        -- lewat pengurutan. UUID v7 terurut menurut waktu.
                        (SELECT m.id FROM messages m
                          WHERE m."conversationId" = $1
                          ORDER BY m.id DESC LIMIT 1),
                        p.last_read_message_id
                    )
                  WHERE p."conversationId" = $1 AND p."userId" = $2`,
                [conversationId, userId]
            )

            if (!affected)
                throw new ResponseError(403, "You are not a participant of this conversation!")

            // Centang dua di layar lawan bicara berubah tanpa perlu refresh.
            emitToConversation(conversationId, "chat:read", { conversationId, userId })

            return { message: "Conversation marked as read!" }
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
