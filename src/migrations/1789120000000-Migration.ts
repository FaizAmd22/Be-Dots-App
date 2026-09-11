import { MigrationInterface, QueryRunner } from "typeorm";

// Tabel notifications. Hanya MENAMBAH tabel baru; tidak ada data lama yang
// disentuh. Ditulis idempoten (IF NOT EXISTS / duplicate_object) supaya aman
// kalau tabelnya sudah terbentuk duluan lewat synchronize di development.
const NIL_UUID = "'00000000-0000-0000-0000-000000000000'";

const FOREIGN_KEYS: Array<[string, string, string]> = [
    ["FK_notification_recipient", "recipientId", "users"],
    ["FK_notification_actor", "actorId", "users"],
    ["FK_notification_thread", "threadId", "threads"],
    ["FK_notification_reply", "replyId", "replies"],
];

export class Migration1789120000000 implements MigrationInterface {
    name = 'Migration1789120000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
            CREATE TABLE IF NOT EXISTS "notifications" (
                "id" uuid NOT NULL DEFAULT uuidv7(),
                "type" character varying(20) NOT NULL,
                "read_at" TIMESTAMP,
                "created_at" TIMESTAMP NOT NULL DEFAULT NOW(),
                "recipientId" integer,
                "actorId" integer,
                "threadId" uuid,
                "replyId" uuid,
                CONSTRAINT "PK_notifications" PRIMARY KEY ("id")
            )
        `);

        for (const [name, column, table] of FOREIGN_KEYS) {
            await queryRunner.query(`
                DO $$ BEGIN
                    ALTER TABLE "notifications" ADD CONSTRAINT "${name}"
                        FOREIGN KEY ("${column}") REFERENCES "${table}"("id")
                        ON DELETE CASCADE ON UPDATE CASCADE;
                EXCEPTION WHEN duplicate_object THEN NULL;
                END $$;
            `);
        }

        // Daftar notifikasi dan hitungan unread milik satu user.
        await queryRunner.query(
            `CREATE INDEX IF NOT EXISTS "IDX_notification_recipient" ON "notifications" ("recipientId", "id")`
        );
        // Menghapus notifikasi saat unlike/unfollow, dan CASCADE saat thread,
        // reply, atau user dihapus. Postgres tidak membuat index FK sendiri.
        await queryRunner.query(
            `CREATE INDEX IF NOT EXISTS "IDX_notification_actor" ON "notifications" ("actorId")`
        );
        await queryRunner.query(
            `CREATE INDEX IF NOT EXISTS "IDX_notification_thread" ON "notifications" ("threadId")`
        );
        await queryRunner.query(
            `CREATE INDEX IF NOT EXISTS "IDX_notification_reply" ON "notifications" ("replyId")`
        );

        // Satu follow/like hanya boleh punya satu notifikasi, walau tombolnya
        // diklik ganda. Balasan tidak ikut: tiap balasan memang kejadian baru.
        await queryRunner.query(`
            CREATE UNIQUE INDEX IF NOT EXISTS "UQ_notification_event" ON "notifications" (
                "recipientId", "actorId", "type",
                COALESCE("threadId", ${NIL_UUID}),
                COALESCE("replyId", ${NIL_UUID})
            ) WHERE "type" IN ('follow', 'like_thread', 'like_reply')
        `);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP TABLE IF EXISTS "notifications"`);
    }
}
