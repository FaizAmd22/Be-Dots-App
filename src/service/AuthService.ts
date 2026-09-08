import { Repository } from "typeorm";
import { User } from "../entities/User";
import { AppDataSource } from "../data-source";
import { googleRegisterSchema, loginSchema, registerSchema } from "../utils/validator/authValidator";
import * as bcrypt from "bcrypt";
import * as jwt from "jsonwebtoken";
import { Request, Response } from "express";
import ResponseError from "../error/responseError";
import { verifyGoogleToken } from "../libs/google";

const DEFAULT_COVER =
    "https://img.freepik.com/free-vector/gradient-grainy-gradient-background_23-2149922127.jpg?w=1380&t=st=1708582592~exp=1708583192~hmac=f37536809572c900ab36010f54a57832a5c9dfd9cc91d8da1d20754d52ed3ee0";

// Menandai token sementara yang hanya boleh dipakai untuk menyelesaikan
// pendaftaran Google, supaya tidak bisa dipakai sebagai token login biasa.
const GOOGLE_SIGNUP_PURPOSE = "google-signup";

export default new (class AuthService {
    private readonly authrepository: Repository<User> = AppDataSource.getRepository(User);

    private signToken(id: number, username: string) {
        return jwt.sign({ id, username }, process.env.SECRET_KEY!, { expiresIn: "7d" });
    }

    async register(req: Request, res: Response) {
        try {
            const { error, value } = registerSchema.validate(req.body);
            if (error) throw new ResponseError(400, error.details[0].message);

            const userCheck = await this.authrepository.countBy({ username: value.username });
            if (userCheck > 0) throw new ResponseError(400, "Username already exist!");

            const hash = await bcrypt.hash(value.password, 10);
            await this.authrepository.save({
                username: value.username,
                password: hash,
                picture: `https://i.pravatar.cc/300?u=${value.username}`,
                cover_photo: DEFAULT_COVER,
                name: value.fullname,
            });

            const get = await this.authrepository.findOne({ where: { username: value.username } });

            const token = this.signToken(get!.id, get!.username);

            return {
                message: "Account created successfully",
                user: {
                    id: get?.id,
                    username: get?.username,
                },
                token: token,
            };
        } catch (error: any) {
            if (error instanceof ResponseError) throw error;
            throw new ResponseError(500, error.message || "Something went wrong during registration");
        }
    }

    async login(req: Request, res: Response) {
        try {
            const { error, value } = loginSchema.validate(req.body);
            if (error) throw new ResponseError(400, error.details[0].message);

            // Satu field menerima username maupun email, supaya user lama tetap
            // bisa masuk dengan username sementara akun Google memakai email.
            const userCheck = await this.authrepository.findOne({
                where: [{ username: value.username }, { email: value.username }],
                select: { id: true, username: true, password: true }
            });
            if (!userCheck) throw new ResponseError(401, "Username or Email is not registered yet!");

            if (!userCheck.password)
                throw new ResponseError(401, "This account was registered with Google. Please use the Sign in with Google button.");

            const isEqual = await bcrypt.compare(value.password, userCheck.password);
            if (!isEqual) throw new ResponseError(401, "Username or Password is not correct!");

            const token = this.signToken(userCheck.id, userCheck.username);

            return {
                message: "Login success",
                user: {
                    id: userCheck.id,
                    username: userCheck.username,
                },
                token: token,
            };
        } catch (error: any) {
            if (error instanceof ResponseError) throw error;
            throw new ResponseError(500, error.message || "Something went wrong during login");
        }
    }

    // Langkah 1 login Google: verifikasi ID token yang dikirim frontend.
    // Akun yang sudah ada langsung dapat token login; akun baru belum dibuat di
    // sini, melainkan diberi signupToken untuk menyelesaikan pemilihan username.
    async loginWithGoogle(req: Request, res: Response) {
        try {
            const { credential } = req.body;
            if (!credential) throw new ResponseError(400, "Google credential is required!");

            const payload = await verifyGoogleToken(credential);

            let user = await this.authrepository.findOne({ where: { google_id: payload.sub } });

            // Akun lama dengan email sama ditautkan ke Google, supaya satu orang
            // tidak berakhir punya dua akun terpisah.
            if (!user) {
                const byEmail = await this.authrepository.findOne({ where: { email: payload.email } });
                if (byEmail) {
                    byEmail.google_id = payload.sub;
                    user = await this.authrepository.save(byEmail);
                }
            }

            if (user) {
                return {
                    message: "Login success",
                    needsUsername: false,
                    user: {
                        id: user.id,
                        username: user.username,
                    },
                    token: this.signToken(user.id, user.username),
                };
            }

            const signupToken = jwt.sign(
                {
                    purpose: GOOGLE_SIGNUP_PURPOSE,
                    google_id: payload.sub,
                    email: payload.email,
                    name: payload.name,
                    picture: payload.picture,
                },
                process.env.SECRET_KEY!,
                { expiresIn: "15m" }
            );

            return {
                message: "Google account is not registered yet, please choose a username.",
                needsUsername: true,
                signupToken,
                profile: {
                    name: payload.name || "",
                    email: payload.email,
                    picture: payload.picture || null,
                },
            };
        } catch (error: any) {
            if (error instanceof ResponseError) throw error;
            throw new ResponseError(500, error.message || "Something went wrong during Google login");
        }
    }

    // Langkah 2 login Google: user sudah memilih username, akun baru dibuat.
    async registerWithGoogle(req: Request, res: Response) {
        try {
            const { error, value } = googleRegisterSchema.validate(req.body);
            if (error) throw new ResponseError(400, error.details[0].message);

            let payload: any;
            try {
                payload = jwt.verify(value.signupToken, process.env.SECRET_KEY!);
            } catch (err) {
                throw new ResponseError(401, "Google signup session has expired, please sign in with Google again!");
            }

            if (payload.purpose !== GOOGLE_SIGNUP_PURPOSE)
                throw new ResponseError(401, "Invalid signup token!");

            const taken = await this.authrepository.countBy({ username: value.username });
            if (taken > 0) throw new ResponseError(400, "Username already exist!");

            // Jaga-jaga kalau akunnya sudah dibuat di tab lain sebelum form ini dikirim.
            const existing = await this.authrepository.findOne({
                where: [{ google_id: payload.google_id }, { email: payload.email }],
            });
            if (existing) throw new ResponseError(400, "This Google account is already registered, please log in!");

            const created = this.authrepository.create({
                username: value.username,
                name: payload.name || value.username,
                email: payload.email,
                google_id: payload.google_id,
                picture: payload.picture || `https://i.pravatar.cc/300?u=${value.username}`,
                cover_photo: DEFAULT_COVER,
            });
            await this.authrepository.save(created);

            return {
                message: "Account created successfully",
                user: {
                    id: created.id,
                    username: created.username,
                },
                token: this.signToken(created.id, created.username),
            };
        } catch (error: any) {
            if (error instanceof ResponseError) throw error;
            throw new ResponseError(500, error.message || "Something went wrong during Google registration");
        }
    }
})();
