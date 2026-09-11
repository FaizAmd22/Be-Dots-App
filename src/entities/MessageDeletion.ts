import { Column, Entity, Index, ManyToOne, PrimaryGeneratedColumn } from "typeorm";
import { User } from "./User";
import { Message } from "./Message";

// Satu baris = satu orang menyembunyikan satu pesan untuk dirinya sendiri.
//
// "Hapus untuk semua" tidak memakai tabel ini — pesannya benar-benar dihapus.
// Tabel ini khusus "hapus untuk saya", supaya pesan tetap ada bagi orang lain.
@Entity({ name: "message_deletions" })
@Index("UQ_message_deletion", ["message", "user"], { unique: true })
export class MessageDeletion {
    @PrimaryGeneratedColumn("uuid")
    id!: string;

    @ManyToOne(() => Message, {
        onUpdate: "CASCADE",
        onDelete: "CASCADE",
    })
    message?: Message;

    @ManyToOne(() => User, {
        onUpdate: "CASCADE",
        onDelete: "CASCADE",
    })
    user?: User;

    @Column({ type: "timestamptz", default: () => "NOW()" })
    created_at!: Date;
}
