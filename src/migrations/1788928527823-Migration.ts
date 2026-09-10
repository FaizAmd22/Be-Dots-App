import { MigrationInterface, QueryRunner } from "typeorm";

// Penanda pesan hasil forward.
export class Migration1788928527823 implements MigrationInterface {
    name = 'Migration1788928527823'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            `ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "is_forwarded" boolean NOT NULL DEFAULT false`
        );
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "messages" DROP COLUMN IF EXISTS "is_forwarded"`);
    }
}
