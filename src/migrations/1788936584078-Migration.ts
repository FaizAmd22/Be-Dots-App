import { MigrationInterface, QueryRunner } from "typeorm";

// Memperbaiki urutan pesan lama setelah id-nya menjadi UUID.
//
// Migrasi sebelumnya membuat semua id sekaligus, sehingga bagian waktu di dalam
// UUID v7 milik seluruh pesan lama nyaris sama dan sisanya acak. Akibatnya
// riwayat percakapan lama tampil dengan urutan ngawur, karena aplikasi
// mengurutkan pesan berdasarkan id.
//
// Di sini id dibuat ulang dengan bagian waktu yang mengikuti created_at
// masing-masing pesan, jadi urutannya kembali sesuai kapan pesan itu dikirim.
export class Migration1788936584078 implements MigrationInterface {
    name = 'Migration1788936584078'

    public async up(queryRunner: QueryRunner): Promise<void> {
        // Pesan dengan created_at yang sama diberi geseran satu milidetik per
        // baris supaya urutannya tetap pasti, bukan bergantung pada bagian acak.
        await queryRunner.query(`
            CREATE TEMP TABLE message_id_map AS
            SELECT
                id AS old_id,
                uuidv7(
                    (created_at
                        + ((ROW_NUMBER() OVER (PARTITION BY created_at ORDER BY id)) - 1)
                          * interval '1 millisecond'
                    ) - now()
                ) AS new_id
            FROM messages
        `);

        // Foreign key message_deletions memakai ON UPDATE CASCADE, jadi ikut
        // terbarui sendiri. last_read_message_id bukan foreign key, jadi harus
        // dipetakan manual — dan HARUS dibaca sebelum id lamanya berubah.
        await queryRunner.query(`
            CREATE TEMP TABLE participant_read_map AS
            SELECT p.id AS participant_id, m.new_id
            FROM conversation_participants p
            JOIN message_id_map m ON m.old_id = p.last_read_message_id
        `);

        await queryRunner.query(`
            UPDATE messages msg SET id = map.new_id
            FROM message_id_map map WHERE map.old_id = msg.id
        `);

        await queryRunner.query(`
            UPDATE conversation_participants p SET last_read_message_id = r.new_id
            FROM participant_read_map r WHERE r.participant_id = p.id
        `);

        await queryRunner.query(`DROP TABLE message_id_map`);
        await queryRunner.query(`DROP TABLE participant_read_map`);
    }

    public async down(): Promise<void> {
        // Hanya menata ulang nilai id; tidak ada bentuk lama untuk dipulihkan.
        throw new Error("Penataan ulang id pesan tidak bisa dibalik.");
    }
}
