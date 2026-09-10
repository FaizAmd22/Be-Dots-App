import { MigrationInterface, QueryRunner } from "typeorm";

// Waktu terakhir user terlihat online.
export class Migration1788934198631 implements MigrationInterface {
    name = 'Migration1788934198631'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "last_seen_at" TIMESTAMP`
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "users" DROP COLUMN IF EXISTS "last_seen_at"`);
    }
}
