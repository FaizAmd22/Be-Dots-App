import { Entity, ManyToOne, PrimaryGeneratedColumn } from "typeorm";
import { User } from "./User";

@Entity({ name: "follows" })
export class Follow {
    @PrimaryGeneratedColumn("uuid")
    id!: string;

    @ManyToOne(() => User, (user) => user.follower, {
        onUpdate: "CASCADE",
        onDelete: "CASCADE",
    })
    follower?: User;

    @ManyToOne(() => User, (user) => user.following, {
        onUpdate: "CASCADE",
        onDelete: "CASCADE",
    })
    following?: User;
}
