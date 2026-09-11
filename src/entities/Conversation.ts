import { Column, Entity, ManyToOne, OneToMany, PrimaryGeneratedColumn } from "typeorm";
import { User } from "./User";
import { ConversationParticipant } from "./ConversationParticipant";
import { Message } from "./Message";

@Entity({ name: "conversations" })
export class Conversation {
    @PrimaryGeneratedColumn("uuid")
    id!: string;

    // false = DM antara dua orang, true = grup.
    @Column({ default: false })
    is_group!: boolean;

    // Hanya dipakai grup; DM memakai nama lawan bicaranya.
    @Column({ length: 100, nullable: true })
    name?: string;

    // Kunci kanonik "idKecil:idBesar" untuk DM, null untuk grup. Constraint unik
    // di sinilah yang benar-benar mencegah DM ganda: pengecekan "cari dulu, kalau
    // tidak ada buat" di level aplikasi masih bisa dilewati dua request paralel.
    // Postgres mengizinkan banyak NULL pada kolom unik, jadi grup tidak bentrok.
    @Column({ length: 64, unique: true, nullable: true })
    dm_key?: string;

    @ManyToOne(() => User, (user) => user.id, {
        onUpdate: "CASCADE",
        onDelete: "SET NULL",
    })
    created_by?: User;

    @OneToMany(() => ConversationParticipant, (participant) => participant.conversation)
    participants?: ConversationParticipant[];

    @OneToMany(() => Message, (message) => message.conversation)
    messages?: Message[];

    @Column({ type: "timestamptz", default: () => "NOW()" })
    created_at!: Date;

    // Disimpan terpisah supaya daftar percakapan bisa diurutkan tanpa subquery
    // ke tabel messages. Diperbarui setiap kali ada pesan baru.
    @Column({ type: "timestamptz", default: () => "NOW()" })
    last_message_at!: Date;
}
