import { Request, Response } from "express";
import FollowService from "../service/FollowService";

export default new (class LikeController {
    async getFollow(req: Request, res: Response) {
        try {
            const response = await FollowService.get(req.params.id)

            return res.status(201).json(response);
        } catch (error: any) {
            return res.status(error.status).json(error.message);
        }
    }

    // Dipakai oleh dua route: /user/... (tamu) dan /users/... (login, lewat
    // AuthMiddleware yang mengisi res.locals.session).
    async getUserFollows(req: Request, res: Response) {
        try {
            const viewerId = res.locals.session?.id ?? null
            const response = await FollowService.getUserFollows(req.params.username, viewerId)

            return res.status(200).json(response);
        } catch (error: any) {
            return res.status(error.status || 500).json({ message: error.message });
        }
    }

    async follow(req: Request, res: Response) {
        try {
            const response = await FollowService.follow(req, res)

            return res.status(201).json(response);
        } catch (error: any) {
            return res.status(error.status).json(error.message);
        }
    }
    
    async unFollow(req: Request, res: Response) {
        try {
            const response = await FollowService.unFollow(req, res)

            return res.status(201).json(response);
        } catch (error: any) {
            return res.status(error.status).json(error.message);
        }
    }
})