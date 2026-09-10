import "reflect-metadata";
import "dotenv/config";
import { DataSource } from "typeorm";

export const AppDataSource = new DataSource({
    type: "postgres",
    host: process.env.POSTGRES_HOST,
    port: Number(process.env.POSTGRES_PORT),
    username: process.env.POSTGRES_USER,
    password: process.env.POSTGRES_PASSWORD,
    database: process.env.POSTGRES_DATABASE,
    ssl: process.env.POSTGRES_SSL === "true" ? { rejectUnauthorized: false } : false,
    synchronize: process.env.NODE_ENV !== "production",
    // Dimatikan secara default; nyalakan sementara dengan TYPEORM_LOGGING=true
    // saat perlu melihat query apa saja yang benar-benar dijalankan.
    logging: process.env.TYPEORM_LOGGING === "true",
    // Mengikuti lokasi file yang sedang dijalankan, bukan NODE_ENV: lewat ts-node
    // __dirname menunjuk ke src/, lewat `node build/index.js` menunjuk ke build/.
    //
    // Sebelumnya ini bergantung pada NODE_ENV, sehingga `npm run dev` memuat entity
    // dari build/*.js padahal kodenya jalan dari src/*.ts. TypeORM menganggapnya dua
    // kelas berbeda, dan semua query yang menyentuh entity gagal dengan 500.
    entities: [__dirname + "/entities/*.{ts,js}"],
    migrations: [__dirname + "/migrations/*.{ts,js}"],
})
