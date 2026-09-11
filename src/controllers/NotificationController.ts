import { Request, Response } from "express";
import NotificationService from "../service/NotificationService";

export default new (class NotificationController {
    async getNotifications(req: Request, res: Response) {
        try {
            const response = await NotificationService.getNotifications(req, res);
            return res.status(200).json(response);
        } catch (error: any) {
            return res.status(error.status || 500).json({ message: error.message });
        }
    }

    async getUnreadCount(req: Request, res: Response) {
        try {
            const response = await NotificationService.getUnreadCount(req, res);
            return res.status(200).json(response);
        } catch (error: any) {
            return res.status(error.status || 500).json({ message: error.message });
        }
    }

    async markAllAsRead(req: Request, res: Response) {
        try {
            const response = await NotificationService.markAllAsRead(req, res);
            return res.status(200).json(response);
        } catch (error: any) {
            return res.status(error.status || 500).json({ message: error.message });
        }
    }
})();
