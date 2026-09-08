import { NextFunction, Request, Response } from "express";
import * as jwt from "jsonwebtoken";
import "dotenv/config";

export default new (class AuthMiddleware {
    Auth(req: Request, res: Response, next: NextFunction) {
        const authHeader = req.headers.authorization;

        if (!authHeader || !authHeader.startsWith("Bearer"))
            return res.status(403).json({ message: "Please login first!" });

        const token = authHeader.split(" ")[1];

        try {
            const verif = <any>jwt.verify(token, process.env.SECRET_KEY!);

            // signupToken Google ditandatangani dengan SECRET_KEY yang sama tapi
            // tidak memuat id user. Tanpa cek ini token itu lolos sebagai sesi
            // dengan id undefined, dan query "where id" tanpa nilai bisa
            // mengembalikan user sembarang.
            if (!verif || typeof verif.id !== "number")
                return res.status(401).json({ message: "Token is not valid" });

            res.locals.session = verif;

            next();
        } catch (error) {
            return res.status(401).json({ message: "Token is not valid" });
        }
    }
})();
