import { Request, Response } from "express"
import { Repository } from "typeorm"
import { AppDataSource } from "../data-source"
import { Thread } from "../entities/Thread"
import ResponseError from "../error/responseError"
import cloudinary from "../libs/cloudinary"
import { createThreadSchema, updateThreadSchema } from "../utils/validator/threadValidator"
import { resolveEditedImages } from "../utils/editedImages"
import LikeService from "./LikeService"
import ReplyService from "./ReplyService"

// Id thread kini UUID. Tanpa pemeriksaan ini, id sembarangan diteruskan ke
// Postgres dan menghasilkan error sintaks yang muncul sebagai 500, bukan 404.
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export default new (class ThreadService {
    private readonly threadRepository: Repository<Thread> = AppDataSource.getRepository(Thread)

    async getAll(req: Request, res: Response) {
        try {
            const author = parseInt(req.query.author as string, 10)
            const username = typeof req.query.username === "string" ? req.query.username : undefined
            
            const page = Math.max(parseInt(req.query.page as string) || 1, 1);
            const limit = Math.min(Math.max(parseInt(req.query.limit as string) || 20, 1), 50);
            const skip = (page - 1) * limit;

            const query = this.threadRepository
                .createQueryBuilder("thread")
                .leftJoinAndSelect("thread.author", "author")
                .loadRelationCountAndMap("thread.likesCount", "thread.likes")
                .loadRelationCountAndMap("thread.repliesCount", "thread.replies")
                .orderBy("thread.created_at", "DESC")
                .take(limit)
                .skip(skip);

            if (!isNaN(author)) query.where("author.id = :author", { author })
            else if (username) query.where("author.username = :username", { username })

            const response = await query.getMany();

            const datas = response.map((item: any) => ({
                id: item.id,
                content: item.content,
                image: item.image,
                images: item.images || (item.image ? [item.image] : []),
                likes: item.likesCount || 0,
                replies: item.repliesCount || 0,
                author: item.author,
                created_at: item.created_at,
                updated_at: item.updated_at,
            }));

            return {
                message: "Success getting all thread!",
                data: datas,
                pagination: {
                    page,
                    limit,
                    hasMore: response.length === limit
                }
            }
        } catch (error) {
            if (error instanceof ResponseError) throw error;
            throw new ResponseError(500, "Something error while getting all thread!");
        }
    }

    async getAllWithAuth(req: Request, res: Response) {
        try {
            const page = Math.max(parseInt(req.query.page as string) || 1, 1);
            const limit = Math.min(Math.max(parseInt(req.query.limit as string) || 20, 1), 50);
            const skip = (page - 1) * limit;

            const query = this.threadRepository
                .createQueryBuilder("thread")
                .leftJoinAndSelect("thread.author", "author")
                .loadRelationCountAndMap("thread.likesCount", "thread.likes")
                .loadRelationCountAndMap("thread.repliesCount", "thread.replies")
                .orderBy("thread.created_at", "DESC")
                .take(limit)
                .skip(skip);

            const author = parseInt(req.query.author as string, 10)
            const username = typeof req.query.username === "string" ? req.query.username : undefined
            if (!isNaN(author)) query.where("author.id = :author", { author })
            else if (username) query.where("author.username = :username", { username })

            const response = await query.getMany();

            const userId = res.locals.session.id;
            const threadIds = response.map((t) => t.id);

            let likedThreadIds = new Set<string>();
            if (threadIds.length > 0) {
                const likedRows: Array<{ threadId: string }> = await AppDataSource.query(
                    `SELECT "threadId" FROM likes WHERE "authorId" = $1 AND "threadId" = ANY($2)`,
                    [userId, threadIds]
                );
                likedThreadIds = new Set(likedRows.map((row) => row.threadId));
            }

            const datas = response.map((item: any) => ({
                id: item.id,
                content: item.content,
                image: item.image,
                images: item.images || (item.image ? [item.image] : []),
                isLike: likedThreadIds.has(item.id),
                likes: item.likesCount || 0,
                replies: item.repliesCount || 0,
                author: item.author,
                created_at: item.created_at,
                updated_at: item.updated_at,
            }));

            return {
                message: "Success getting all thread!",
                data: datas,
                pagination: {
                    page,
                    limit,
                    hasMore: response.length === limit
                }
            }
        } catch (error) {
            if (error instanceof ResponseError) throw error;
            throw new ResponseError(500, "Something error while getting all thread!");
        }
    }

    async getThread(req: Request, res: Response) {
        try {
            const id = req.params.id
            if (!UUID_PATTERN.test(id)) throw new ResponseError(404, "Thread not found!")
            // console.log("id :", id);
            
            const response = await this.threadRepository
            .createQueryBuilder("thread")
            .leftJoinAndSelect("thread.author", "author")
            .leftJoinAndSelect("thread.likes", "likes")
            .leftJoinAndSelect("likes.author", "likeAuthor")
            .leftJoinAndSelect("thread.replies", "replies")
            .leftJoinAndSelect("replies.author", "replyAuthor")
            .where("thread.id = :id", { id })
            .orderBy("thread.created_at", "DESC")
            .getOne();

            if (!response) throw new ResponseError(404, "Thread not found!");

            const datas = {
                id: response!.id,
                content: response!.content,
                image: response!.image,
                images: response!.images || (response!.image ? [response!.image] : []),
                likes: response!.likes!.length,
                likedPerson: response!.likes,
                replies: response!.replies!.length,
                reply: response!.replies,
                author: response!.author,
                created_at: response!.created_at,
                updated_at: response!.updated_at,
            }

            return {
                message: "Success getting thread!",
                data: datas
            }
        } catch (error) {
            if (error instanceof ResponseError) throw error;
            throw new ResponseError(500, "Something error while getting thread!");
        }
    }

    async getThreadWithAuth(req: Request, res: Response) {
        try {
            const id = req.params.id
            if (!UUID_PATTERN.test(id)) throw new ResponseError(404, "Thread not found!")
            // console.log("id :", id);
            
            const userId = res.locals.session.id

            // Ketiganya hanya butuh id thread dan id user, tidak saling
            // bergantung, jadi dijalankan bersamaan. Sebelumnya berderet
            // sehingga waktunya menumpuk tiga kali perjalanan ke database.
            const [response, isLiked, reply] = await Promise.all([
                this.threadRepository
                    .createQueryBuilder("thread")
                    .leftJoinAndSelect("thread.author", "author")
                    .leftJoinAndSelect("thread.likes", "likes")
                    .leftJoinAndSelect("thread.replies", "replies")
                    .leftJoinAndSelect("replies.author", "replyAuthor")
                    .where("thread.id = :id", { id })
                    .orderBy("replies.id", "DESC")
                    .getOne(),
                LikeService.getLikeThread(id, userId),
                ReplyService.getReply(id, userId),
            ])

            if (!response) throw new ResponseError(404, "Thread not found!");

            const datas = {
                id: response!.id,
                content: response!.content,
                image: response!.image,
                images: response!.images || (response!.image ? [response!.image] : []),
                isLike: isLiked,
                likes: response!.likes!.length,
                likedPerson: response!.likes,
                replies: response!.replies!.length,
                reply,
                author: response!.author,
                created_at: response!.created_at,
                updated_at: response!.updated_at,
            }

            // await redisClient.del("users");
            // await redisClient.del("threads");
            // await redisClient.del("threadsWithAuth")
            return {
                message: "Success getting thread!",
                data: datas
            }
        } catch (error) {
            if (error instanceof ResponseError) throw error;
            throw new ResponseError(500, "Something error while getting thread!");
        }
    }

    async createThread(req: Request, res: Response) {
        let data: any
        const userId = res.locals.session.id
        console.log("user id :", userId);
        

        // Beberapa gambar sekaligus. Percabangan empat kondisi yang lama tidak
        // lagi diperlukan setelah gambar ditangani sebagai daftar.
        const files = (req.files as Express.Multer.File[]) || [];

        data = {
            content: req.body.content,
            author: userId,
        };

        const {error, value} = createThreadSchema.validate(data)
        if(error) return res.status(400).json({ message: error.message})

        if (!files.length && !value.content) {
            return {message: "data can't be empty!"}
        }

        const images = files.length
            ? await cloudinary.destinations(files.map((file) => file.filename))
            : [];

        const valid = {
            content: value.content || undefined,
            author: value.author,
            images: images.length ? images : undefined,
            // Gambar pertama tetap mengisi kolom lama.
            image: images[0],
        };
        
        // insert(), bukan save(): save() membungkus INSERT dalam transaksi,
        // jadi butuh tiga perjalanan ke database untuk satu baris.
        await this.threadRepository.insert(valid);
        // await redisClient.del("users");
        // await redisClient.del("threads");
        // await redisClient.del("threadsWithAuth")

        return {
            message: "Thread created!",
            data: valid,
        };
    }

    async update(req: Request, res: Response) {
        let data: any
        
        const id = req.params.id
        if (!UUID_PATTERN.test(id)) throw new ResponseError(404, "Thread not found!")

        const session = res.locals.session.id

        const oldData = await this.threadRepository.findOne({
            where: { id: id },
            relations: {
                author: true,
            },
            select: {
                author: {
                    id: true,
                }
            }
        })
        
        // Tanpa pemeriksaan ini, thread yang tidak ada membuat oldData bernilai
        // null dan aksesnya melempar TypeError yang muncul sebagai 500.
        if (!oldData) throw new ResponseError(404, "Thread not found!")

        if (oldData.author?.id !== session)
            throw new ResponseError(403, "You don't have permission to update other people thread!");

        const files = (req.files as Express.Multer.File[]) || [];

        data = { content: req.body.content };

        const { error, value } = updateThreadSchema.validate(data)
        if (error) throw new ResponseError(400, error.message);

        const uploaded = files.length
            ? await cloudinary.destinations(files.map((file) => file.filename))
            : [];

        const currentImages = oldData.images || (oldData.image ? [oldData.image] : []);
        const { images, changed } = resolveEditedImages(
            req.body.keepImages,
            currentImages,
            uploaded
        );

        if (!value.content && !images.length)
            throw new ResponseError(400, "Konten dan gambar tidak boleh kosong bersamaan!");

        // Membedakan "field tidak dikirim" dari "dikirim tapi dikosongkan":
        // yang pertama berarti biarkan apa adanya, yang kedua berarti hapus
        // teksnya. Tanpa ini, mengosongkan teks tidak pernah tersimpan.
        const valid: any = {};
        if (req.body.content !== undefined) valid.content = value.content || null;

        if (changed) {
            valid.images = images.length ? images : null;
            valid.image = images[0] || null;
        }
        
        console.log("valid :", valid);
        await this.threadRepository.update(id, valid);
        // await redisClient.del("users");
        // await redisClient.del("threads");
        // await redisClient.del("threadsWithAuth")

        return {
            message: "Thread updated!",
            data: valid,
        };
    }
    
    async delete(id: any, session: number) {
        const oldData = await this.threadRepository.findOne({ where: id, relations: { author: true } });
        if (!oldData) throw new ResponseError(404, "Not Found");

        if (session !== oldData.author!.id) throw new ResponseError(403, "Cannot delete another user's Thread");

        await this.threadRepository.delete(id);
        // await redisClient.del("users");
        // await redisClient.del("threads");
        // await redisClient.del("threadsWithAuth")
        
        return {
            message: "Thread deleted",
        };
    }
})