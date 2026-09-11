import { Request, Response } from "express"
import { Equal, Repository } from "typeorm"
import { AppDataSource } from "../data-source"
import { Follow } from "../entities/Follow"
import { User } from "../entities/User"
import ResponseError from "../error/responseError"
import NotificationService from "./NotificationService"

export default new (class FollowService {
    private readonly followRepository: Repository<Follow> = AppDataSource.getRepository(Follow)

    async get(id: any) {
        const responseFollowing = await AppDataSource.getRepository(User).find({
            where: {
                following: {follower: Equal(id)}
            },
            relations: {
                following: true,
            }
        })

        const followingRedis = responseFollowing.map((val) => {
            return {
                ...val,
                isFollow: true,
            };
        });

        const responseFollower = await AppDataSource.getRepository(User).find({
            where: { follower: { following: Equal(id) } },
            relations: { follower: true }
        })
        
            const followerRedis = await Promise.all(
                responseFollower.map(async (val) => {
                    const isFollow = await this.getFollow(val.id, id);
    
                    return {
                        ...val,
                        isFollow,
                    };
                })
            );

        return {
            message: "Success get data folow!",
            follower: followerRedis,
            following: followingRedis
        }
    }

    async getFollow(following: number, follower: number) {
        const response = await this.followRepository.count({
            where: {
                following: Equal(following),
                follower: Equal(follower)
            }
        })

        if (response != 0) return true
        else return false
    }

    // Daftar followers & following milik user mana pun (berdasarkan username).
    //
    // Beda dengan get(): isFollow di sini dihitung dari sudut pandang user
    // yang SEDANG MELIHAT, supaya tombol Follow/Unfollow di tiap kartu benar.
    // get() menghitungnya dari sudut pandang pemilik profil, yang hanya tepat
    // untuk daftar milik sendiri. viewerId null untuk tamu: semua isFollow false.
    async getUserFollows(username: string, viewerId: number | null) {
        const users = await AppDataSource.query(
            `SELECT id, name, username, picture FROM users WHERE username = $1`,
            [username]
        )
        if (!users[0]) throw new ResponseError(404, "User not found!")

        // joinColumn: sisi relasi yang ditampilkan; whereColumn: sisi pemilik daftar.
        const listQuery = (joinColumn: string, whereColumn: string) => `
            SELECT u.id, u.name, u.username, u.picture, u.bio,
                   EXISTS (
                       SELECT 1 FROM follows v
                       WHERE v."followerId" = $2::int AND v."followingId" = u.id
                   ) AS "isFollow"
            FROM follows f
            JOIN users u ON u.id = f."${joinColumn}"
            WHERE f."${whereColumn}" = $1
            ORDER BY f.id DESC`

        const [follower, following] = await Promise.all([
            AppDataSource.query(listQuery("followerId", "followingId"), [users[0].id, viewerId]),
            AppDataSource.query(listQuery("followingId", "followerId"), [users[0].id, viewerId]),
        ])

        return {
            message: "Success get user follows!",
            user: users[0],
            follower,
            following,
        }
    }

    async follow(req: Request, res: Response) {
        const following = req.body.following
        const follower = res.locals.session.id
        // console.log("Following :", following);
        // console.log("Follower :", follower);
        if (follower == following) throw new ResponseError(403, "Can't follow yourself!")

        const checkFollower = await AppDataSource.getRepository(User).find({
            where: {
                id: following
            }
        })
        // console.log("checkFollower :", checkFollower);
        if (!checkFollower[0]) throw new ResponseError(403, "User not found!")

        const isFollow = await this.followRepository.countBy({
            following: Equal(following),
            follower: Equal(follower),
        })
        if (isFollow) throw new ResponseError(400, "You've already follow this user!")
        
        await this.followRepository.save({ following, follower })
        await NotificationService.notifyFollow(follower, Number(following))

        return {
            message: "Follow Success!"
        }
    }

    async unFollow(req: Request, res: Response) {
        const following = req.body.following
        const follower = res.locals.session.id
        // console.log("Following :", following);
        // console.log("Follower :", follower);
        if (follower == following) throw new ResponseError(403, "Can't unfollow yourself!")

        const checkFollower = await AppDataSource.getRepository(User).find({
            where: {
                id: following
            }
        })
        console.log("checkFollower :", checkFollower);
        
        if (!checkFollower[0]) throw new ResponseError(403, "User not found!")

        const isFollow = await this.followRepository.findOne({
            where: {
                following: Equal(following),
                follower: Equal(follower),
            }
        })
        if(!isFollow) throw new ResponseError(400, "You're not follow this user!")
        
        await this.followRepository.delete({ follower, following })
        // Follow yang dibatalkan tidak lagi layak diberitahukan.
        await NotificationService.removeFollow(follower, Number(following))

        return {
            message: "Unfollow Success!"
        }
    }
})