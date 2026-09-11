import { Column, Entity, Index, ManyToOne, PrimaryGeneratedColumn } from "typeorm";
import { User } from "./User";
import { Conversation } from "./Conversation";

@Entity({ name: "messages" })
// Riwayat pesan selalu diambil per percakapan dan diurutkan dengan id.
@Index("IDX_message_conversation_id", ["conversation", "id"])
export class Message {
    @PrimaryGeneratedColumn("uuid")
    id!: string;

    @ManyToOne(() => Conversation, (conversation) => conversation.messages, {
        onUpdate: "CASCADE",
        onDelete: "CASCADE",
    })
    conversation?: Conversation;

    // SET NULL, bukan CASCADE: kalau satu orang menghapus akunnya, pesannya
    // tidak ikut lenyap dari percakapan lawan bicaranya.
    @ManyToOne(() => User, (user) => user.messages, {
        onUpdate: "CASCADE",
        onDelete: "SET NULL",
    })
    sender?: User;

    // Boleh kosong kalau pesannya hanya berisi gambar.
    @Column({ length: 1000, nullable: true })
    content?: string;

    // URL hasil upload Cloudinary.
    @Column({ nullable: true })
    image?: string;

    // Daftar URL gambar. Kolom `image` yang lama dibiarkan ada dan tetap diisi
    // gambar pertama, supaya data serta kode lama tidak ikut rusak.
    @Column("text", { array: true, nullable: true })
    images?: string[];

    // Ditandai saat pesan lahir dari forward, dipakai untuk label "Diteruskan".
    @Column({ default: false })
    is_forwarded!: boolean;

    // Id yang dibuat klien saat mengirim. Dikembalikan lewat response REST maupun
    // event socket, supaya pesan optimistic bisa dicocokkan dan tidak tampil dua kali.
    @Column({ length: 64, nullable: true })
    client_id?: string;

    @Column({ type: "timestamptz", default: () => "NOW()" })
    created_at!: Date;
}
