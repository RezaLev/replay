# Replay

Aplikasi React dan Vite untuk memutar rekaman pengujian beserta timeline dan detail network. Contoh menggunakan rekaman CRUD pengguna.

## Menjalankan

```sh
npm install
npm run dev
```

Buka alamat yang ditampilkan Vite. Gunakan `npm run build` untuk menghasilkan versi produksi di `dist/`, lalu `npm run preview` untuk melihat hasil build.

Klik langkah untuk menuju perkiraan waktu di video dan klik request untuk melihat payload serta respons. Tab Console kosong pada contoh karena console tidak direkam.

## Membuka rekaman lain

Pilih **Buka rekaman**, lalu pilih video dan JSON berupa array event (atau objek dengan properti `events`). Event memiliki `waktu` ISO. Langkah menggunakan `langkah`; network menggunakan `metode`, `url`, `status`, `payload`, dan `response`. Event console dapat menggunakan `type: "console"`, `message`, dan `level`. Waktu relatif dihitung dari langkah pertama, sehingga bersifat perkiraan jika video dimulai sebelumnya.

Berkas diproses lokal di browser. Nilai properti bernama password, token, authorization, cookie, atau secret disembunyikan saat ditampilkan. Pastikan video dan data aman dibagikan: penyaringan nama properti tidak menjamin semua rahasia tersaring.

## Hasil otomatis dari skill Playwright

Saat `playwright-user-report` menjalankan tes, helper mendaftarkan setiap percobaan ke `recordings/`, dikelompokkan menggunakan path direktori kerja proyek. Pada halaman depan, buka **Folder proyek** untuk memilih proyek, atau **Rekaman** untuk melihat seluruh hasil. Gunakan pencarian untuk menemukan proyek atau pengujian. Replay harus berjalan melalui `npm run dev` untuk menyediakan daftar ini; versi build statis tidak menyediakan API lokal tersebut.

Video dan event network/console hanya tersedia jika tes merekamnya. Jika timeline tidak dilampirkan, Replay menyusun perkiraan langkah dari hasil Playwright; jika video atau log tidak ada, aplikasi menampilkannya sebagai tidak tersedia. File hasil tersimpan di komputer ini dan dapat berisi data pengujian, jadi jangan unggah folder `recordings/` tanpa pemeriksaan.

## Mengelola rekaman

Pada kartu rekaman, pilih tombol `⋯` untuk mengubah nama, memindahkan ke folder proyek lain yang sudah ada, mengarsipkan, atau menghapus. Rekaman yang diarsipkan tersedia di tab **Arsip** dan dapat dipulihkan. Hapus memindahkan berkas ke `recordings/.trash/`; pemulihan dari tempat sampah belum tersedia melalui antarmuka.

Untuk pengujian yang dijalankan dari direktori sementara, tentukan proyek yang diuji dengan `--project-root /path/ke/proyek` sebelum pemisah `--` pada perintah skill. Jika tidak ditentukan, direktori kerja Playwright digunakan sebagai folder proyek.
