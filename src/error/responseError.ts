export default class ResponseError extends Error {
    status: number;
    constructor(status: number, message: string) {
        super(message);
        this.status = status;

        // Wajib untuk target ES5: konstruktor Error bawaan mengembalikan objek
        // baru, sehingga rantai prototype-nya putus dan "instanceof ResponseError"
        // selalu false tanpa baris ini.
        Object.setPrototypeOf(this, ResponseError.prototype);
    }
}