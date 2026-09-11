import { Request, Response } from "express";
import { Repository } from "typeorm";
import { AppDataSource } from "../data-source";
import { Reply } from "../entities/Reply";
import ResponseError from "../error/responseError";
import cloudinary from "../libs/cloudinary";
import { createReplySchema, updateReplySchema } from "../utils/validator/replyValidator";
import { resolveEditedImages } from "../utils/editedImages";
import LikeService from "./LikeService";
import NotificationService from "./NotificationService";

export default new (class ReplyService {
    private readonly replyRepository: Repository<Reply> = AppDataSource.getRepository(Reply)

    async getAll(req: Request, res: Response) {
        try {
            const response = await this.replyRepository.find({
                order: {
                    id: "DESC"
                },
                relations: {
                    author: true,
                    thread: true,
                    likes: true
                }
            });

            // console.log("thread :", response[0]);
            console.log("userId :", res.locals.session);
            

            const datas = [];
            let i = 0
            
            if (!res.locals.session) {
                
                return {
                    message: "Success getting all thread!",
                    data: response
                }
            } else {
                // const userId = res.locals.session.id
                const userId = req.body.userId
                const likedReplyRows: Array<{ replyId: string }> = await AppDataSource.query(
                    `SELECT "replyId" FROM likes WHERE "authorId" = $1 AND "replyId" IS NOT NULL`,
                    [userId]
                )
                const likedReplyIds = new Set(likedReplyRows.map((row) => row.replyId))

                for (i; i < response.length; i++) {
                    const isLiked = likedReplyIds.has(response[i].id)
                    
                    datas.push({
                        id: response[i].id,
                        content: response[i].content,
                        image: response[i].image,
                        images: response[i].images || (response[i].image ? [response[i].image] : []),
                        isLike: isLiked,
                        likes: response[i].likes!.length,
                        replies: response[i].replies!.length,
                        author: response[i].author,
                        created_at: response[i].created_at,
                    });
                }
    
                return {
                    message: "Success getting all reply!",
                    data: datas
                }
            }
        } catch (error) {
            throw new ResponseError(500, "Something error while getting all reply!");
        }
    }

    async getReply(threadId: string, userId: number) {
        
        const response = await this.replyRepository
            .createQueryBuilder("reply")
            .leftJoinAndSelect("reply.author", "author")
            .leftJoinAndSelect("reply.likes", "likes")
            .leftJoinAndSelect("reply.replies", "replies")
            .where("reply.thread = :thread", { thread: threadId })
            .orderBy("reply.created_at", "DESC")
            .getMany();
        // const likes = response.map(async (val) => await LikeService.getLikeReply(val.id, userId));

        const replies = [];
        let i = 0;
        const len = response.length;
        const likedRows: Array<{ replyId: string }> = await AppDataSource.query(
            `SELECT "replyId" FROM likes WHERE "authorId" = $1 AND "replyId" IS NOT NULL`,
            [userId]
        )
        const likedIds = new Set(likedRows.map((row) => row.replyId))

        for (i; i < len; i++) {
            const isLike = likedIds.has(response[i].id)

            replies.push({
                id: response[i].id,
                content: response[i].content,
                image: response[i].image,
                images: response[i].images || (response[i].image ? [response[i].image] : []),
                likes: response[i].likes!.length,
                isLike: isLike,
                replies: response[i].replies!.length,
                author: response[i].author,
                created_at: response[i].created_at,
            });
        }
        // await redisClient.del("threadsWithAuth")
        // await redisClient.del("threads");
        
        return {
            message: "Success getting all reply!",
            data: replies
        }
    }

    async create(req: Request, res: Response) {
        let data: any

        const loginSession = res.locals.session
        // console.log(loginSession);
        
        const idParams = req.params.id
        // console.log("idParams :", idParams);

        data = {
            content: req.body.content,
            thread: idParams,
            author: loginSession.id,
        };

        const files = (req.files as Express.Multer.File[]) || [];

        const {error, value} = createReplySchema.validate(data)
        if(error) throw new ResponseError(403, error.message)

        if (!files.length && !value.content) {
            return {message: "data can't be empty!"}
        }

        const images = files.length
            ? await cloudinary.destinations(files.map((file) => file.filename))
            : [];

        const valid = {
            content: value.content || undefined,
            thread: value.thread,
            author: value.author,
            images: images.length ? images : undefined,
            image: images[0],
        };
        
        // insert(), bukan save(): save() membungkus INSERT dalam transaksi.
        const inserted = await this.replyRepository.insert(valid);
        await NotificationService.notifyReply(loginSession.id, inserted.identifiers[0].id);
        // await redisClient.del("threadsWithAuth")
        // await redisClient.del("threads");


        return {
            message: "Reply created!",
            data: valid,
        };
    }

    async update(req: Request, res: Response) {
        const id = req.params.id
        const session = res.locals.session.id

        const oldData = await this.replyRepository.findOne({
            where: { id },
            relations: { author: true },
        })

        if (!oldData) throw new ResponseError(404, "Reply Not Found")
        if (oldData.author?.id !== session)
            throw new ResponseError(403, "Cannot edit another user's Reply")

        const files = (req.files as Express.Multer.File[]) || []

        const { error, value } = updateReplySchema.validate({ content: req.body.content })
        if (error) throw new ResponseError(400, error.message)

        const uploaded = files.length
            ? await cloudinary.destinations(files.map((file) => file.filename))
            : []

        const currentImages = oldData.images || (oldData.image ? [oldData.image] : [])
        const { images, changed } = resolveEditedImages(
            req.body.keepImages,
            currentImages,
            uploaded
        )

        if (!value.content && !images.length)
            throw new ResponseError(400, "Konten dan gambar tidak boleh kosong bersamaan!")

        // Membedakan "field tidak dikirim" dari "dikirim tapi dikosongkan":
        // yang pertama berarti biarkan apa adanya, yang kedua berarti hapus
        // teksnya. Tanpa ini, mengosongkan teks tidak pernah tersimpan.
        const valid: any = {}
        if (req.body.content !== undefined) valid.content = value.content || null

        if (changed) {
            valid.images = images.length ? images : null
            valid.image = images[0] || null
        }

        await this.replyRepository.update(id, valid)

        return {
            message: "Reply updated!",
            data: valid,
        }
    }

    async delete(id: any, session: number) {
        const oldData = await this.replyRepository.findOne({ where: id, relations: { author: true } });
        if (!oldData) throw new ResponseError(404, "Reply Not Found");

        if (session !== oldData.author!.id) throw new ResponseError(403, "Cannot delete another user's Reply");

        await this.replyRepository.delete(id);
        // await redisClient.del("threadsWithAuth")
        // await redisClient.del("threads");

        return {
            message: "Reply deleted",
        };
    }
})