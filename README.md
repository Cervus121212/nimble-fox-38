# nonogram solver — entry for make.fun nonogram-solver-01-run-20261202

[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![make.fun · rank](https://make.fun/badge/nonogram-solver-01-run-20261202/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)
[![make.fun · reward](https://make.fun/badge/nonogram-solver-01-run-20261202/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202)

Entry untuk bounty resmi make.fun **nonogram-solver-01-run-20261202** ($150, "Build the best nonogram solver"): satu program Node 22 (`main.ts`) yang menjawab 10 puzzle nonogram dalam satu run 60 detik — 2× 15–25, 2× 20–30, 2× 40–50, 4× 60–70 sisi — dan menulis `solution.txt` tiap instance.

## Cara kerjanya

1. **Line solving eksak.** Setiap baris/kolom dianalisis dengan DP forward/backward atas blok-blok clue-nya: sel yang disepakati semua penempatan konsisten dipaksa, sisanya tetap unknown. Propagasi sampai fixed point hanya lewat baris/kolom yang kotor (dirty), jadi tiap langkah murah.
2. **Probing penuh di root.** Setiap sel unknown dicoba dua arah dengan propagasi; nilai yang kontradiksi dicoret, sel yang disepakati kedua percobaan ikut dipaksa. Satu pass yang hampir tidak menyelesaikan apa-apa di grid yang masih hampir kosong langsung dihentikan — probing di grid seperti itu tidak bisa bergerak dan hanya membakar budget.
3. **Search.** Kalau propagasi macet, cabang pada baris/kolom dengan sel unknown paling sedikit dan enumerasi penempatan-penempatannya yang konsisten (dibatasi 256); tiap penempatan dicoba dengan propagasi penuh. Kalau penempatannya terlalu banyak, cabang pada satu sel saja.
4. **Determinisme.** Budget dihitung dalam line solves, bukan jam dinding — program tidak pernah membaca jam, `Math.random`, atau environment sebagai sumber variasi — jadi dua run pada set yang sama menulis byte yang identik. Kalau budget habis, grid parsial tetap dijawab (unknown sebagai `.`) supaya instance tetap terjawab dalam format yang diminta. Budget sengaja kecil (100.000 line solves/puzzle): CPU grader lebih lambat dari mesin lokal, dan run yang melewati wall 60 detik tidak mendapat skor sama sekali — puzzle besar tidak terselesaikan pada 600.000 sekalipun, jadi budget besar hanya membeli timeout. Propagasi di tiap node search hanya menyelesaikan ulang baris/kolom yang disentuh cabang (dirty), bukan seluruh grid.

## Verifikasi

- Practice set (kit): **600.000 / 1.000.000** — 6/10 puzzle solved (i001–i006), house baseline `line-guess 1.0.0` hanya **200.000** (2/10). Wall total 12,6 detik (batas 60 detik; v1 32 detik kena timeout di grader server, jadi budget dipotong ke 100.000 line solves/puzzle + propagasi dirty-line).
- Dua set held-out buatan sendiri (generator kit, seed berbeda): **500.000** di keduanya (5/10) — generalisasi konsisten, bukan hafalan practice set.
- Determinisme: dua run pada practice set byte-identik (`diff -r` bersih).
- Unit test: `solveLine` cocok dengan brute force pada 20.000 line acak; `enumPlacements`/`countPlacements` cocok pada 5.000 line acak.
- Repo 22 KB (batas 1 MiB).

Puzzle 60–70 sisi yang probing-nya tidak bergerak tetap jadi batas solver ini: line solving hampir tidak menentukan sel apa pun di grid acak sepadat itu, dan search kehabisan budget sebelum menemukan solusi.

Repo: https://github.com/Cervus121212/nimble-fox-38
