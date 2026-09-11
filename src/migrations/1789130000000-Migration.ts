import { MigrationInterface, QueryRunner } from "typeorm";

// Semua kolom waktu: timestamp (tanpa zona) -> timestamptz.
//
// Kolom tanpa zona hanya menyimpan "jam dinding" tanpa keterangan zonanya.
// Driver pg lalu membacanya sebagai waktu LOKAL mesin backend: di Render (UTC)
// kebetulan benar, tapi di mesin ber-zona WIB semua waktu mundur 7 jam
// ("7 hours" untuk notifikasi yang baru masuk). Arah sebaliknya juga rusak:
// Date yang ditulis dari mesin WIB tersimpan sebagai jam WIB, bukan UTC.
//
// timestamptz menyimpan titik waktu absolut, jadi hasilnya sama di mana pun
// backend dijalankan. Nilai lama diisi NOW() dengan zona sesi database (GMT),
// karena itu ditafsirkan sebagai UTC.
const COLUMNS: Array<[string, string]> = [
    ["conversation_participants", "joined_at"],
    ["conversations", "created_at"],
    ["conversations", "last_message_at"],
    ["message_deletions", "created_at"],
    ["messages", "created_at"],
    ["notifications", "created_at"],
    ["notifications", "read_at"],
    ["replies", "created_at"],
    ["threads", "created_at"],
    ["threads", "updated_at"],
    ["users", "created_at"],
    ["users", "last_seen_at"],
];

const typeOf = async (queryRunner: QueryRunner, table: string, column: string) => {
    const rows = await queryRunner.query(
        `SELECT data_type FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2`,
        [table, column]
    );
    return rows[0]?.data_type as string | undefined;
};

export class Migration1789130000000 implements MigrationInterface {
    name = 'Migration1789130000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        // last_seen_at yang ditulis backend lokal (zona WIB) tersimpan 7 jam
        // lebih maju sehingga terlihat "di masa depan". Yang jelas-jelas di masa
        // depan dikoreksi; sisanya tidak bisa dibedakan dan akan tertimpa
        // sendiri saat user tersebut offline berikutnya.
        if ((await typeOf(queryRunner, "users", "last_seen_at")) === "timestamp without time zone") {
            await queryRunner.query(
                `UPDATE "users" SET "last_seen_at" = "last_seen_at" - INTERVAL '7 hours'
                 WHERE "last_seen_at" > (now() AT TIME ZONE 'UTC')`
            );
        }

        for (const [table, column] of COLUMNS) {
            // Idempoten: kolom yang sudah timestamptz dilewati.
            if ((await typeOf(queryRunner, table, column)) !== "timestamp without time zone") continue;

            await queryRunner.query(
                `ALTER TABLE "${table}" ALTER COLUMN "${column}" TYPE timestamptz USING "${column}" AT TIME ZONE 'UTC'`
            );
        }
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        for (const [table, column] of COLUMNS) {
            if ((await typeOf(queryRunner, table, column)) !== "timestamp with time zone") continue;

            await queryRunner.query(
                `ALTER TABLE "${table}" ALTER COLUMN "${column}" TYPE timestamp USING "${column}" AT TIME ZONE 'UTC'`
            );
        }
    }
}
