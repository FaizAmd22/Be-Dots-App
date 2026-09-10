import { MigrationInterface, QueryRunner } from "typeorm";

// Dukungan banyak gambar untuk thread, reply, dan pesan.
//
// Kolom `image` yang lama sengaja TIDAK dihapus: nilainya dipindahkan ke
// `images` dan tetap diisi gambar pertama, jadi data lama aman dan kode yang
// belum sempat diperbarui tidak ikut rusak.
export class Migration1788925340867 implements MigrationInterface {
    name = 'Migration1788925340867'

    private readonly tables = ["threads", "replies", "messages"];

    public async up(queryRunner: QueryRunner): Promise<void> {
        for (const table of this.tables) {
            await queryRunner.query(
                `ALTER TABLE "${table}" ADD COLUMN IF NOT EXISTS "images" text[]`
            );

            // Pindahkan gambar tunggal yang sudah ada menjadi array berisi satu item.
            await queryRunner.query(
                `UPDATE "${table}"
                    SET "images" = ARRAY["image"]
                  WHERE "image" IS NOT NULL AND "images" IS NULL`
            );
        }
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        for (const table of this.tables) {
            await queryRunner.query(`ALTER TABLE "${table}" DROP COLUMN IF EXISTS "images"`);
        }
    }
}
