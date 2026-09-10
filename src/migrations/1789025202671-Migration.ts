import { MigrationInterface, QueryRunner } from "typeorm";

// Migration 1788936295484 (id -> uuid) men-DROP lalu membuat ulang kolom id dan
// kolom-kolom acuannya. Postgres ikut menghapus setiap index yang memuat kolom
// yang di-DROP, jadi index di bawah ini hilang tanpa pesan apa pun:
//
// - IDX_message_conversation_id: tanpa ini, memuat pesan, menghitung unread,
//   dan mencari pesan terakhir membaca SELURUH tabel messages.
// - UQ_conversation_participant / UQ_message_deletion: selain mempercepat cek
//   keanggotaan, keduanya yang mencegah baris ganda. orIgnore() pada "hapus
//   untuk saya" pun bergantung pada index unik ini.
//
// Ditambah IDX_conversation_participant_user untuk "percakapan milik user X"
// (daftar percakapan dan hitungan unread), yang tidak terlayani index unik di
// atas karena kolom pertamanya conversationId.
//
// Namanya sama dengan yang tertulis di @Index entity, supaya tidak bentrok
// dengan synchronize di development.
export class Migration1789025202671 implements MigrationInterface {
    name = 'Migration1789025202671'

    public async up(queryRunner: QueryRunner): Promise<void> {
        // Selama index unik tidak ada, baris ganda bisa saja sudah masuk, dan
        // CREATE UNIQUE INDEX gagal kalau masih ada. Yang disisakan adalah baris
        // dengan batas baca terjauh, supaya hitungan unread tidak mundur.
        await queryRunner.query(`
            DELETE FROM conversation_participants a
            USING conversation_participants b
            WHERE a."conversationId" = b."conversationId"
              AND a."userId" = b."userId"
              AND (COALESCE(a.last_read_message_id, '00000000-0000-0000-0000-000000000000'), a.id)
                < (COALESCE(b.last_read_message_id, '00000000-0000-0000-0000-000000000000'), b.id)
        `);
        await queryRunner.query(`
            DELETE FROM message_deletions a
            USING message_deletions b
            WHERE a."messageId" = b."messageId"
              AND a."userId" = b."userId"
              AND a.id < b.id
        `);

        await queryRunner.query(
            `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_conversation_participant" ON "conversation_participants" ("conversationId", "userId")`
        );
        await queryRunner.query(
            `CREATE INDEX IF NOT EXISTS "IDX_conversation_participant_user" ON "conversation_participants" ("userId")`
        );
        await queryRunner.query(
            `CREATE INDEX IF NOT EXISTS "IDX_message_conversation_id" ON "messages" ("conversationId", "id")`
        );
        await queryRunner.query(
            `CREATE UNIQUE INDEX IF NOT EXISTS "UQ_message_deletion" ON "message_deletions" ("messageId", "userId")`
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP INDEX IF EXISTS "UQ_message_deletion"`);
        await queryRunner.query(`DROP INDEX IF EXISTS "IDX_message_conversation_id"`);
        await queryRunner.query(`DROP INDEX IF EXISTS "IDX_conversation_participant_user"`);
        await queryRunner.query(`DROP INDEX IF EXISTS "UQ_conversation_participant"`);
    }
}
