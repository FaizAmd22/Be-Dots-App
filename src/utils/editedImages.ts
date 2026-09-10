import ResponseError from "../error/responseError";
import { MAX_IMAGES } from "../middlewares/uploadFile";

// Menyusun daftar gambar akhir saat mengedit thread atau balasan.
//
// keepImages berisi URL gambar lama yang ingin DIPERTAHANKAN, dikirim sebagai
// satu string JSON supaya "tidak ada yang dipertahankan" bisa dibedakan dari
// "field-nya tidak dikirim sama sekali":
//   - tidak dikirim -> gambar lama dibiarkan apa adanya, unggahan baru ditambahkan
//   - dikirim []    -> semua gambar lama dihapus
export function resolveEditedImages(
    rawKeep: unknown,
    currentImages: string[],
    uploaded: string[]
): { images: string[]; changed: boolean } {
    if (rawKeep === undefined || rawKeep === null) {
        return {
            images: uploaded.length ? [...currentImages, ...uploaded] : currentImages,
            changed: uploaded.length > 0,
        };
    }

    let requested: unknown;
    try {
        requested = typeof rawKeep === "string" ? JSON.parse(rawKeep) : rawKeep;
    } catch (error) {
        throw new ResponseError(400, "Format keepImages tidak valid!");
    }

    if (!Array.isArray(requested))
        throw new ResponseError(400, "keepImages harus berupa daftar!");

    // Hanya URL yang memang milik konten ini yang boleh dipertahankan, supaya
    // URL sembarangan tidak bisa diselipkan lewat field ini.
    const kept = (requested as string[]).filter((url) => currentImages.includes(url));
    const images = [...kept, ...uploaded];

    if (images.length > MAX_IMAGES)
        throw new ResponseError(400, `Maksimal ${MAX_IMAGES} gambar!`);

    return { images, changed: true };
}
