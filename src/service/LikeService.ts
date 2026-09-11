import { Request, Response } from "express"
import { Repository } from "typeorm"
import { AppDataSource } from "../data-source"
import { Like } from "../entities/Like"
import ResponseError from "../error/responseError"
import { createLikeReplySchema, createLikeThreadSchema } from "../utils/validator/likeValidator"
import NotificationService from "./NotificationService"

export default new (class LikeService {
    private readonly likeRepository: Repository<Like> = AppDataSource.getRepository(Like)

    async getLike(req: Request, res: Response) {
        try {
            const response = await this.likeRepository.find({
                relations: {
                    author: true,
                    thread: true
                }
            })

            console.log("Like :", response)
            return {
                message: "Success get all like!",
                data: response
            }
        } catch (error) {
            throw new ResponseError(400, "Error while get all like!")
        }
    }

    async getLikeThread(threadId: string, authorId: number) {
        const response = await this.likeRepository
            .createQueryBuilder("like")
            .where("like.thread = :thread", { thread: threadId })
            .andWhere("like.author = :author", { author: authorId })
            .getOne();

        if (response) {
            // await redisClient.del("threadsWithAuth")
            return true
        }

        // await redisClient.del("threadsWithAuth")
        return false
    }

    async likeThread(req: Request, res: Response) {
        const threadId = req.params.threadId
        // console.log("thread Id :", threadId);
        const data = {
            thread: threadId
        }

        const { error, value } = createLikeThreadSchema.validate(data)
        if (error) throw new ResponseError(400, error.message)

        const loginSession = res.locals.session
        // console.log(loginSession);
        // console.log(value);

        // Langsung coba hapus. Kalau ada barisnya berarti sebelumnya sudah
        // di-like, dan urusannya selesai dalam SATU perjalanan ke database.
        //
        // Sebelumnya: SELECT dulu, lalu save() yang membungkus INSERT dalam
        // START TRANSACTION/COMMIT — total empat perjalanan untuk satu klik.
        // Query builder dipakai supaya jumlah baris terhapus terbaca lewat
        // "affected". AppDataSource.query() untuk DELETE mengembalikan
        // [rows, affected] — array yang panjangnya SELALU 2, sehingga memeriksa
        // .length akan selalu bernilai benar.
        const removed = await this.likeRepository
            .createQueryBuilder()
            .delete()
            .where(`"authorId" = :authorId AND "threadId" = :threadId`, {
                authorId: loginSession.id,
                threadId: value.thread,
            })
            .execute()

        if (removed.affected) {
            await NotificationService.removeThreadLike(loginSession.id, value.thread)
            return { message: "Succes remove like!", data: { liked: false } }
        }

        // Notifikasi tidak bergantung pada baris like-nya, jadi keduanya
        // dikirim bersamaan dan like tidak bertambah lambat.
        const [inserted] = await Promise.all([
            this.likeRepository.insert({
                thread: value.thread,
                author: { id: loginSession.id },
            }),
            NotificationService.notifyThreadLike(loginSession.id, value.thread),
        ])

        return {
            message: "Success like!",
            data: { id: inserted.identifiers[0].id, liked: true }
        }
    }

    async getLikeReply(replyId: string, authorId: number) {
        const chk = await this.likeRepository
            .createQueryBuilder("like")
            .where("like.reply = :reply", { reply: replyId })
            .andWhere("like.author = :author", { author: authorId })
            .getOne();

        if (chk) {
            // await redisClient.del("threadsWithAuth")
            return true;
        }
        
        // await redisClient.del("threadsWithAuth")
        return false;
    }

    async likeReply(req: Request, res: Response) {
        // Id reply sudah UUID. parseInt() yang dulu di sini mengubahnya menjadi
        // angka acak (atau NaN), sehingga like pada reply selalu gagal.
        const { error, value } = createLikeReplySchema.validate({ reply: req.params.replyId })
        if (error) throw new ResponseError(400, error.message)

        const loginSession = res.locals.session

        // Pola yang sama dengan likeThread: coba hapus dulu, dan kalau tidak
        // ada yang terhapus berarti ini like baru.
        const removed = await this.likeRepository
            .createQueryBuilder()
            .delete()
            .where(`"authorId" = :authorId AND "replyId" = :replyId`, {
                authorId: loginSession.id,
                replyId: value.reply,
            })
            .execute()

        if (removed.affected) {
            await NotificationService.removeReplyLike(loginSession.id, value.reply)
            return { message: "Succes remove like!", data: { liked: false } }
        }

        const [inserted] = await Promise.all([
            this.likeRepository.insert({
                reply: { id: value.reply },
                author: { id: loginSession.id },
            }),
            NotificationService.notifyReplyLike(loginSession.id, value.reply),
        ])

        return {
            message: "Success like!",
            data: { id: inserted.identifiers[0].id, liked: true }
        }
    }
})()