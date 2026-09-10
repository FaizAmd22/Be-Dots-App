import { MigrationInterface, QueryRunner } from "typeorm";

// Mengubah id semua tabel menjadi UUID v7, kecuali "users" yang sengaja tetap
// integer (id-nya tertanam di dalam JWT; mengubahnya akan melempar keluar semua
// user yang sedang login).
//
// Dipakai uuidv7(), bukan uuidv4(): id pesan menyimpan URUTAN. Tiga hal
// bergantung padanya — urutan tampil pesan, hitungan pesan belum dibaca, dan
// batas centang baca. UUID v4 yang acak akan merusak ketiganya, sementara v7
// terurut menurut waktu sehingga perbandingan ">" tetap bermakna.
export class Migration1788936295484 implements MigrationInterface {
    name = 'Migration1788936295484'

    // Menukar kolom id sebuah tabel menjadi uuid, sekaligus menerjemahkan semua
    // acuan di tabel anak. Urutannya penting: kolom baru diisi SELAGI id lama
    // masih ada, baru setelah itu kolomnya ditukar.
    private async toUuid(
        qr: QueryRunner,
        table: string,
        children: Array<{ table: string; column: string; foreignKey?: boolean }> = []
    ): Promise<void> {
        await qr.query(`ALTER TABLE "${table}" ADD COLUMN "__id_new" uuid NOT NULL DEFAULT uuidv7()`);

        for (const child of children) {
            await qr.query(`ALTER TABLE "${child.table}" ADD COLUMN "__${child.column}_new" uuid`);
            await qr.query(
                `UPDATE "${child.table}" c SET "__${child.column}_new" = p."__id_new"
                 FROM "${table}" p WHERE p."id" = c."${child.column}"`
            );
        }

        // Nama foreign key dicari, bukan ditulis tetap: nama buatan TypeORM
        // berbeda-beda antar database.
        await qr.query(`
            DO $$
            DECLARE r RECORD;
            BEGIN
                FOR r IN
                    SELECT conname, conrelid::regclass::text AS child
                    FROM pg_constraint
                    WHERE contype = 'f' AND confrelid = '${table}'::regclass
                LOOP
                    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', r.child, r.conname);
                END LOOP;
            END $$;
        `);

        await qr.query(`
            DO $$
            DECLARE pk text;
            BEGIN
                SELECT conname INTO pk FROM pg_constraint
                WHERE conrelid = '${table}'::regclass AND contype = 'p';
                IF pk IS NOT NULL THEN
                    EXECUTE format('ALTER TABLE "${table}" DROP CONSTRAINT %I', pk);
                END IF;
            END $$;
        `);

        await qr.query(`ALTER TABLE "${table}" DROP COLUMN "id"`);
        await qr.query(`ALTER TABLE "${table}" RENAME COLUMN "__id_new" TO "id"`);
        await qr.query(`ALTER TABLE "${table}" ADD CONSTRAINT "PK_${table}" PRIMARY KEY ("id")`);

        for (const child of children) {
            await qr.query(`ALTER TABLE "${child.table}" DROP COLUMN "${child.column}"`);
            await qr.query(
                `ALTER TABLE "${child.table}" RENAME COLUMN "__${child.column}_new" TO "${child.column}"`
            );

            // last_read_message_id bukan foreign key: nilainya boleh menunjuk ke
            // pesan yang sudah dihapus, dan tidak boleh ikut terhapus bersamanya.
            if (child.foreignKey !== false) {
                await qr.query(`
                    ALTER TABLE "${child.table}"
                    ADD CONSTRAINT "FK_${child.table}_${child.column}"
                    FOREIGN KEY ("${child.column}") REFERENCES "${table}"("id")
                    ON DELETE CASCADE ON UPDATE CASCADE
                `);
            }
        }
    }

    public async up(queryRunner: QueryRunner): Promise<void> {
        // threads sudah uuid, tapi versi 4 yang acak. Ikut dimigrasikan supaya
        // seluruh aplikasi memakai jenis yang sama.
        await this.toUuid(queryRunner, "threads", [
            { table: "replies", column: "threadId" },
            { table: "likes", column: "threadId" },
        ]);

        await this.toUuid(queryRunner, "replies", [
            { table: "likes", column: "replyId" },
            // Balasan atas balasan: tabel ini menunjuk ke dirinya sendiri.
            { table: "replies", column: "replyId" },
        ]);

        await this.toUuid(queryRunner, "conversations", [
            { table: "conversation_participants", column: "conversationId" },
            { table: "messages", column: "conversationId" },
        ]);

        await this.toUuid(queryRunner, "messages", [
            { table: "message_deletions", column: "messageId" },
            { table: "conversation_participants", column: "last_read_message_id", foreignKey: false },
        ]);

        // Tabel yang tidak dirujuk siapa pun.
        await this.toUuid(queryRunner, "likes");
        await this.toUuid(queryRunner, "follows");
        await this.toUuid(queryRunner, "conversation_participants");
        await this.toUuid(queryRunner, "message_deletions");
    }

    public async down(): Promise<void> {
        // Id angka berurutan tidak bisa dipulihkan dari UUID; membalik migrasi
        // ini akan menghasilkan id yang berbeda dan memutus seluruh tautannya.
        throw new Error(
            "Migrasi id ke UUID tidak bisa dibalik otomatis. Pulihkan dari cadangan database."
        );
    }
}
