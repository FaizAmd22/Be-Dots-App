import { Request, Response } from "express";
import ChatService from "../service/ChatService";

export default new (class ChatController {
    async getConversations(req: Request, res: Response) {
        try {
            const response = await ChatService.getConversations(req, res);
            return res.status(200).json(response);
        } catch (error: any) {
            return res.status(error.status || 500).json({ message: error.message });
        }
    }

    async createConversation(req: Request, res: Response) {
        try {
            const response = await ChatService.createConversation(req, res);
            return res.status(201).json(response);
        } catch (error: any) {
            return res.status(error.status || 500).json({ message: error.message });
        }
    }

    async getMessages(req: Request, res: Response) {
        try {
            const response = await ChatService.getMessages(req, res);
            return res.status(200).json(response);
        } catch (error: any) {
            return res.status(error.status || 500).json({ message: error.message });
        }
    }

    async createMessage(req: Request, res: Response) {
        try {
            const response = await ChatService.createMessage(req, res);
            return res.status(201).json(response);
        } catch (error: any) {
            return res.status(error.status || 500).json({ message: error.message });
        }
    }

    async deleteMessages(req: Request, res: Response) {
        try {
            const response = await ChatService.deleteMessages(req, res);
            return res.status(200).json(response);
        } catch (error: any) {
            return res.status(error.status || 500).json({ message: error.message });
        }
    }

    async forwardMessages(req: Request, res: Response) {
        try {
            const response = await ChatService.forwardMessages(req, res);
            return res.status(201).json(response);
        } catch (error: any) {
            return res.status(error.status || 500).json({ message: error.message });
        }
    }

    async markAsRead(req: Request, res: Response) {
        try {
            const response = await ChatService.markAsRead(req, res);
            return res.status(200).json(response);
        } catch (error: any) {
            return res.status(error.status || 500).json({ message: error.message });
        }
    }

    async getUnreadCount(req: Request, res: Response) {
        try {
            const response = await ChatService.getUnreadCount(req, res);
            return res.status(200).json(response);
        } catch (error: any) {
            return res.status(error.status || 500).json({ message: error.message });
        }
    }
})();
