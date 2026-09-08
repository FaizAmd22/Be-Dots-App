import { MigrationInterface, QueryRunner } from "typeorm";

// Kolom & constraint untuk login Google.
//
// Ditulis idempoten (IF NOT EXISTS / cek constraint dulu) karena di environment
// non-production `synchronize: true` masih aktif, jadi ada kemungkinan sebagian
// perubahan ini sudah lebih dulu dibuat otomatis oleh TypeORM saat `npm run dev`.
export class Migration1788833155914 implements MigrationInterface {
    name = 'Migration1788833155914'

    // Menambahkan UNIQUE hanya kalau kolomnya belum punya unique constraint apa pun.
    // Nama constraint buatan `synchronize` berbeda (UQ_<hash>), jadi yang dicek
    // kolomnya, bukan nama constraint-nya.
    private async addUnique(queryRunner: QueryRunner, column: string, constraintName: string): Promise<void> {
        await queryRunner.query(`
            DO $$
            BEGIN
                IF NOT EXISTS (
                    SELECT 1
                    FROM information_schema.table_constraints tc
                    JOIN information_schema.constraint_column_usage ccu
                        ON ccu.constraint_name = tc.constraint_name
                        AND ccu.table_schema = tc.table_schema
                    WHERE tc.table_name = 'users'
                        AND tc.constraint_type = 'UNIQUE'
                        AND ccu.column_name = '${column}'
                ) THEN
                    ALTER TABLE "users" ADD CONSTRAINT "${constraintName}" UNIQUE ("${column}");
                END IF;
            END $$;
        `);
    }

    public async up(queryRunner: QueryRunner): Promise<void> {
        // Akun yang mendaftar lewat Google tidak punya password.
        await queryRunner.query(`ALTER TABLE "users" ALTER COLUMN "password" DROP NOT NULL`);
        await queryRunner.query(`ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "email" character varying(255)`);
        await queryRunner.query(`ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "google_id" character varying(100)`);

        await this.addUnique(queryRunner, "username", "UQ_users_username");
        await this.addUnique(queryRunner, "email", "UQ_users_email");
        await this.addUnique(queryRunner, "google_id", "UQ_users_google_id");
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "users" DROP CONSTRAINT IF EXISTS "UQ_users_google_id"`);
        await queryRunner.query(`ALTER TABLE "users" DROP CONSTRAINT IF EXISTS "UQ_users_email"`);
        await queryRunner.query(`ALTER TABLE "users" DROP CONSTRAINT IF EXISTS "UQ_users_username"`);
        await queryRunner.query(`ALTER TABLE "users" DROP COLUMN IF EXISTS "google_id"`);
        await queryRunner.query(`ALTER TABLE "users" DROP COLUMN IF EXISTS "email"`);
        await queryRunner.query(`ALTER TABLE "users" ALTER COLUMN "password" SET NOT NULL`);
    }
}
