import { Entity, PrimaryGeneratedColumn, Column, OneToMany } from "typeorm";
import { Thread } from "./Thread";
import { Reply } from "./Reply";
import { Like } from "./Like";
import { Follow } from "./Follow";
import { ConversationParticipant } from "./ConversationParticipant";
import { Message } from "./Message";

@Entity({ name: "users" })
export class User {
    @PrimaryGeneratedColumn()
    id!: number;

    @Column({ length: 100 })
    name!: string;

    @Column({ length: 100, unique: true })
    username!: string;

    // Nullable: akun yang dibuat lewat Google tidak punya password.
    @Column({ length: 255, select: false, nullable: true })
    password?: string;

    // Diisi hanya untuk akun Google. Nullable karena user lama mendaftar tanpa email.
    @Column({ length: 255, unique: true, nullable: true })
    email?: string;

    // Google account id (klaim "sub" dari ID token).
    @Column({ length: 100, unique: true, nullable: true })
    google_id?: string;

    @Column({ nullable: true })
    picture?: string;

    @Column({ nullable: true })
    cover_photo?: string;

    @Column({ nullable: true })
    bio?: string;

    @OneToMany(() => Follow, (follow) => follow.follower)
    follower?: Follow[];

    @OneToMany(() => Follow, (follow) => follow.following)
    following?: Follow[];

    @OneToMany(() => Thread, (thread) => thread.author)
    threads?: Thread[];

    @OneToMany(() => Like, (like) => like.author)
    likes?: Like[];

    @OneToMany(() => Reply, (reply) => reply.author)
    replies?: Reply[];

    @OneToMany(() => ConversationParticipant, (participant) => participant.user)
    conversations?: ConversationParticipant[];

    @OneToMany(() => Message, (message) => message.sender)
    messages?: Message[];

    // Diperbarui saat koneksi socket terakhir milik user ini terputus.
    // Null berarti belum pernah online sejak fitur ini ada.
    @Column({ type: "timestamptz", nullable: true })
    last_seen_at?: Date;

    @Column({ type: "timestamptz", default: () => "NOW()" })
    created_at!: Date;
}
