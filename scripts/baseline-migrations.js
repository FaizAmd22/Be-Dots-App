/*
 * Skema database ini awalnya dibuat oleh TypeORM `synchronize: true`, bukan oleh
 * migration. Akibatnya tabel `migrations` belum pernah ada, dan begitu migration
 * diaktifkan TypeORM akan mengira migration pertama belum jalan lalu mencoba
 * CREATE TABLE di atas tabel yang sudah ada.
 *
 * Script ini dijalankan SEKALI untuk menandai migration awal sebagai
 * "sudah diterapkan", tanpa mengeksekusi SQL-nya. Aman dijalankan berulang kali:
 * kalau sudah tercatat, tidak melakukan apa-apa.
 *
 *   node scripts/baseline-migrations.js
 */
require("dotenv/config");
const { Client } = require("pg");

// Migration awal yang isinya membuat seluruh tabel. Tabel-tabel ini sudah ada
// di database, jadi migration-nya cukup dicatat, bukan dijalankan.
const BASELINE = { timestamp: 1707783913775, name: "Migration1707783913775" };

async function main() {
    const client = new Client({
        host: process.env.POSTGRES_HOST,
        port: Number(process.env.POSTGRES_PORT),
        user: process.env.POSTGRES_USER,
        password: process.env.POSTGRES_PASSWORD,
        database: process.env.POSTGRES_DATABASE,
        ssl: process.env.POSTGRES_SSL === "true" ? { rejectUnauthorized: false } : false,
    });

    await client.connect();

    try {
        const users = await client.query("SELECT to_regclass('public.users') AS t");
        if (!users.rows[0].t) {
            console.log(
                "Tabel 'users' belum ada, berarti database ini masih kosong.\n" +
                "Tidak perlu baseline: jalankan saja `npm run migrate:run`."
            );
            return;
        }

        await client.query(
            `CREATE TABLE IF NOT EXISTS "migrations" (
                "id" SERIAL PRIMARY KEY,
                "timestamp" bigint NOT NULL,
                "name" character varying NOT NULL
            )`
        );

        const existing = await client.query('SELECT 1 FROM "migrations" WHERE "name" = $1', [BASELINE.name]);
        if (existing.rowCount > 0) {
            console.log(`Baseline sudah tercatat (${BASELINE.name}). Tidak ada perubahan.`);
            return;
        }

        await client.query('INSERT INTO "migrations" ("timestamp", "name") VALUES ($1, $2)', [
            BASELINE.timestamp,
            BASELINE.name,
        ]);
        console.log(`Baseline dicatat: ${BASELINE.name}`);
        console.log("Sekarang jalankan `npm run build && npm run migrate:run` untuk menerapkan migration berikutnya.");
    } finally {
        await client.end();
    }
}

main().catch((error) => {
    console.error("Baseline gagal:", error.message);
    process.exit(1);
});
