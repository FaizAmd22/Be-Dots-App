import { Column, Entity, Index, ManyToOne, PrimaryGeneratedColumn } from "typeorm";
import { User } from "./User";
import { Thread } from "./Thread";
import { Reply } from "./Reply";

// Satu baris = satu kejadian (satu follow, satu like, satu balasan). Grouping
// "A dan 3 lainnya" dihitung saat dibaca, bukan disimpan, supaya unlike atau
// unfollow cukup menghapus barisnya sendiri tanpa merapikan kelompok.
//
// Nama index sama dengan yang dibuat migration, supaya tidak bentrok dengan
// synchronize di development.
@Entity({ name: "notifications" })
@Index("IDX_notification_recipient", ["recipient", "id"])
@Index("IDX_notification_actor", ["actor"])
@Index("IDX_notification_thread", ["thread"])
@Index("IDX_notification_reply", ["reply"])
export class Notification {
    @PrimaryGeneratedColumn("uuid")
    id!: string;

    // follow | like_thread | like_reply | reply
    @Column({ length: 20 })
    type!: string;

    @ManyToOne(() => User, { onUpdate: "CASCADE", onDelete: "CASCADE" })
    recipient?: User;

    @ManyToOne(() => User, { onUpdate: "CASCADE", onDelete: "CASCADE" })
    actor?: User;

    // Thread yang bersangkutan, juga untuk like_reply, supaya notifikasinya
    // bisa langsung membuka halaman detail thread.
    @ManyToOne(() => Thread, { onUpdate: "CASCADE", onDelete: "CASCADE", nullable: true })
    thread?: Thread;

    // like_reply: reply yang disukai. reply: balasan yang baru dibuat.
    // CASCADE membuat notifikasinya ikut hilang saat reply itu dihapus.
    @ManyToOne(() => Reply, { onUpdate: "CASCADE", onDelete: "CASCADE", nullable: true })
    reply?: Reply;

    @Column({ type: "timestamptz", nullable: true })
    read_at?: Date | null;

    @Column({ type: "timestamptz", default: () => "NOW()" })
    created_at!: Date;
}
