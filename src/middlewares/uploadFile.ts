import { NextFunction, Request, Response } from "express";
import multer = require("multer");

// Batas jumlah gambar per thread / reply / pesan.
export const MAX_IMAGES = 4;

// Sebelumnya fileSize: Infinity, artinya satu berkas raksasa bisa menghabiskan
// disk sementara Render yang terbatas. 5 MB per gambar sudah lebih dari cukup.
const MAX_FILE_SIZE = 5 * 1024 * 1024;

export default class FileUpload {
    private fieldName: string;
    private storage: multer.StorageEngine;
    private uploadFile: multer.Multer;

    constructor(fieldName: string) {
        this.fieldName = fieldName;
        this.storage = multer.diskStorage({
            destination: (req, file, cb) => {
                cb(null, "src/upload/");
            },
            filename: (req, file, cb) => {
                // Wajib ada bagian acak: saat mengunggah beberapa gambar sekaligus,
                // semuanya punya fieldname sama dan tiba pada milidetik yang sama,
                // sehingga Date.now() saja membuat berkasnya saling menimpa.
                const unixSuffix = Date.now();
                const random = Math.random().toString(36).slice(2, 8);
                cb(null, `${file.fieldname}-${unixSuffix}-${random}.png`);
            }
        });
        this.uploadFile = multer({
            storage: this.storage,
            limits: {
                fileSize: MAX_FILE_SIZE,
                files: MAX_IMAGES
            }
        });
    }

    public handleUpload(req: Request, res: Response, next: NextFunction) {
        this.uploadFile.single(this.fieldName)(req, res, (error: any) => {
            if (error) return res.status(400).json({ message: error.message });
            next();
        });
    }

    // Versi banyak berkas untuk thread, reply, dan pesan.
    public handleUploadMultiple(req: Request, res: Response, next: NextFunction) {
        this.uploadFile.array(this.fieldName, MAX_IMAGES)(req, res, (error: any) => {
            if (error) return res.status(400).json({ message: error.message });
            next();
        });
    }
}
