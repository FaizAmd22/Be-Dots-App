import { MigrationInterface, QueryRunner } from "typeorm";

// Mengubah threads.id dari angka berurutan menjadi UUID.
//
// Tidak bisa sekadar ALTER TYPE: dua tabel menunjuk ke kolom ini
// (replies.threadId dan likes.threadId), jadi urutannya harus kolom baru diisi
// lebih dulu, foreign key dilepas, kolom ditukar, lalu foreign key dipasang
// kembali. Semuanya berjalan dalam satu transaksi milik TypeORM, sehingga kalau
// ada satu langkah gagal, tidak ada perubahan yang tersisa separuh jalan.
export class Migration1788935148819 implements MigrationInterface {
    name = 'Migration1788935148819'

    public async up(queryRunner: QueryRunner): Promise<void> {
        // TypeORM memakai uuid_generate_v4() untuk kolom uuid.
        await queryRunner.query(`CREATE EXTENSION IF NOT EXISTS "uuid-ossp"`);

        // 1. Siapkan id baru untuk tiap thread.
        await queryRunner.query(
            `ALTER TABLE "threads" ADD COLUMN IF NOT EXISTS "id_uuid" uuid NOT NULL DEFAULT uuid_generate_v4()`
        );

        // 2. Terjemahkan acuan di tabel anak memakai pasangan id lama-baru.
        await queryRunner.query(`ALTER TABLE "replies" ADD COLUMN IF NOT EXISTS "threadId_uuid" uuid`);
        await queryRunner.query(`ALTER TABLE "likes" ADD COLUMN IF NOT EXISTS "threadId_uuid" uuid`);

        await queryRunner.query(
            `UPDATE "replies" r SET "threadId_uuid" = t."id_uuid" FROM "threads" t WHERE t."id" = r."threadId"`
        );
        await queryRunner.query(
            `UPDATE "likes" l SET "threadId_uuid" = t."id_uuid" FROM "threads" t WHERE t."id" = l."threadId"`
        );

        // 3. Lepas foreign key lama. Namanya dicari, bukan ditulis tetap, karena
        //    nama buatan TypeORM berbeda-beda antar database.
        await queryRunner.query(`
            DO $$
            DECLARE r RECORD;
            BEGIN
                FOR r IN
                    SELECT tc.constraint_name, tc.table_name
                    FROM information_schema.table_constraints tc
                    JOIN information_schema.constraint_column_usage ccu
                      ON ccu.constraint_name = tc.constraint_name
                    WHERE tc.constraint_type = 'FOREIGN KEY'
                      AND ccu.table_name = 'threads'
                      AND ccu.column_name = 'id'
                LOOP
                    EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', r.table_name, r.constraint_name);
                END LOOP;
            END $$;
        `);

        // 4. Tukar kolom id pada threads.
        await queryRunner.query(`
            DO $$
            DECLARE pk_name text;
            BEGIN
                SELECT conname INTO pk_name FROM pg_constraint
                WHERE conrelid = 'threads'::regclass AND contype = 'p';

                IF pk_name IS NOT NULL THEN
                    EXECUTE format('ALTER TABLE "threads" DROP CONSTRAINT %I', pk_name);
                END IF;
            END $$;
        `);

        await queryRunner.query(`ALTER TABLE "threads" DROP COLUMN "id"`);
        await queryRunner.query(`ALTER TABLE "threads" RENAME COLUMN "id_uuid" TO "id"`);
        await queryRunner.query(`ALTER TABLE "threads" ADD CONSTRAINT "PK_threads" PRIMARY KEY ("id")`);

        // 5. Tukar kolom acuan di tabel anak.
        await queryRunner.query(`ALTER TABLE "replies" DROP COLUMN "threadId"`);
        await queryRunner.query(`ALTER TABLE "replies" RENAME COLUMN "threadId_uuid" TO "threadId"`);
        await queryRunner.query(`ALTER TABLE "likes" DROP COLUMN "threadId"`);
        await queryRunner.query(`ALTER TABLE "likes" RENAME COLUMN "threadId_uuid" TO "threadId"`);

        // 6. Pasang kembali foreign key-nya.
        await queryRunner.query(`
            ALTER TABLE "replies" ADD CONSTRAINT "FK_replies_thread"
            FOREIGN KEY ("threadId") REFERENCES "threads"("id") ON DELETE CASCADE ON UPDATE CASCADE
        `);
        await queryRunner.query(`
            ALTER TABLE "likes" ADD CONSTRAINT "FK_likes_thread"
            FOREIGN KEY ("threadId") REFERENCES "threads"("id") ON DELETE CASCADE ON UPDATE CASCADE
        `);
    }

    public async down(): Promise<void> {
        // Sengaja tidak disediakan: id lama berupa angka berurutan tidak bisa
        // dipulihkan dari UUID, jadi membalik migrasi ini akan menghasilkan id
        // yang berbeda dan memutus tautan yang sudah terlanjur dibagikan.
        throw new Error(
            "Migrasi id thread ke UUID tidak bisa dibalik otomatis. Pulihkan dari cadangan database."
        );
    }
}
