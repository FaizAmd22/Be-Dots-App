import { Column, Entity, Index, ManyToOne, PrimaryGeneratedColumn } from "typeorm";
import { User } from "./User";
import { Conversation } from "./Conversation";

// Satu baris = satu orang di dalam satu percakapan. Dipisah dari Conversation
// supaya DM dan grup memakai bentuk yang sama, hanya beda jumlah barisnya.
@Entity({ name: "conversation_participants" })
@Index("UQ_conversation_participant", ["conversation", "user"], { unique: true })
// "Percakapan milik user X" (daftar percakapan, hitungan unread). Index unik di
// atas tidak melayaninya karena kolom pertamanya conversation.
@Index("IDX_conversation_participant_user", ["user"])
export class ConversationParticipant {
    @PrimaryGeneratedColumn("uuid")
    id!: string;

    @ManyToOne(() => Conversation, (conversation) => conversation.participants, {
        onUpdate: "CASCADE",
        onDelete: "CASCADE",
    })
    conversation?: Conversation;

    @ManyToOne(() => User, (user) => user.conversations, {
        onUpdate: "CASCADE",
        onDelete: "CASCADE",
    })
    user?: User;

    // Dasar perhitungan badge unread: pesan dengan id lebih besar dari ini
    // berarti belum dibaca. Null berarti belum pernah membuka percakapan.
    //
    // Sengaja memakai id, bukan timestamp: NOW() di Postgres mengembalikan waktu
    // awal transaksi, sehingga dua pesan bisa punya created_at yang sama persis
    // dan hitungan unread jadi meleset.
    @Column({ type: "uuid", nullable: true })
    last_read_message_id?: string;

    @Column({ type: "timestamptz", default: () => "NOW()" })
    joined_at!: Date;
}
