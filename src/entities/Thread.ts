import { Column, Entity, ManyToOne, OneToMany, PrimaryGeneratedColumn } from "typeorm";
import { User } from "./User";
import { Like } from "./Like";
import { Reply } from "./Reply";

@Entity({ name: "threads" })
export class Thread {
    // UUID, bukan angka berurutan: id thread muncul di URL publik, dan angka
    // berurutan memberi tahu siapa pun berapa banyak thread yang ada sekaligus
    // memudahkan menebak thread lain.
    @PrimaryGeneratedColumn("uuid")
    id!: string;

    @Column({ length: 160, nullable: true })
    content?: string;

    @Column({ nullable: true })
    image?: string;

    // Daftar URL gambar. Kolom `image` yang lama dibiarkan ada dan tetap diisi
    // gambar pertama, supaya data serta kode lama tidak ikut rusak.
    @Column("text", { array: true, nullable: true })
    images?: string[];

    @OneToMany(() => Like, (like) => like.thread)
    likes?: Like[];

    @OneToMany(() => Reply, (reply) => reply.thread)
    replies?: Reply[];

    @ManyToOne(() => User, (user) => user.id, {
        onUpdate: "CASCADE",
        onDelete: "SET NULL",
    })
    author?: User;

    @Column({ type: "timestamptz", default: () => "NOW()" })
    created_at!: Date;

    @Column({ type: "timestamptz", default: () => "NOW()" })
    updated_at?: Date;
}
