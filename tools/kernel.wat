;; out[i][j] = a[i] . w[j] + b[j]   for i < n rows of length d, j < m rows of length d. d is a multiple of 16.
(module
  (memory (export "mem") 1)
  (func (export "mm") (param $a i32) (param $n i32) (param $w i32) (param $m i32) (param $d i32) (param $b i32) (param $o i32)
    (local $i i32) (local $j i32) (local $p i32) (local $q i32) (local $e i32) (local $row i32)
    (local $s0 v128) (local $s1 v128) (local $s2 v128) (local $s3 v128)
    (local.set $row (i32.shl (local.get $d) (i32.const 2)))
    (block $done (br_if $done (i32.eqz (local.get $n)))
    (loop $rows
      (local.set $j (i32.const 0))
      (local.set $q (local.get $w))
      (loop $cols
        (local.set $p (local.get $a))
        (local.set $e (i32.add (local.get $a) (local.get $row)))
        (local.set $s0 (v128.const f32x4 0 0 0 0)) (local.set $s1 (local.get $s0)) (local.set $s2 (local.get $s0)) (local.set $s3 (local.get $s0))
        (loop $dot
          (local.set $s0 (f32x4.add (local.get $s0) (f32x4.mul (v128.load (local.get $p)) (v128.load (local.get $q)))))
          (local.set $s1 (f32x4.add (local.get $s1) (f32x4.mul (v128.load offset=16 (local.get $p)) (v128.load offset=16 (local.get $q)))))
          (local.set $s2 (f32x4.add (local.get $s2) (f32x4.mul (v128.load offset=32 (local.get $p)) (v128.load offset=32 (local.get $q)))))
          (local.set $s3 (f32x4.add (local.get $s3) (f32x4.mul (v128.load offset=48 (local.get $p)) (v128.load offset=48 (local.get $q)))))
          (local.set $q (i32.add (local.get $q) (i32.const 64)))
          (br_if $dot (i32.lt_u (local.tee $p (i32.add (local.get $p) (i32.const 64))) (local.get $e))))
        (local.set $s0 (f32x4.add (f32x4.add (local.get $s0) (local.get $s1)) (f32x4.add (local.get $s2) (local.get $s3))))
        (f32.store (local.get $o) (f32.add (f32.load (i32.add (local.get $b) (i32.shl (local.get $j) (i32.const 2))))
          (f32.add (f32.add (f32x4.extract_lane 0 (local.get $s0)) (f32x4.extract_lane 1 (local.get $s0))) (f32.add (f32x4.extract_lane 2 (local.get $s0)) (f32x4.extract_lane 3 (local.get $s0))))))
        (local.set $o (i32.add (local.get $o) (i32.const 4)))
        (br_if $cols (i32.lt_u (local.tee $j (i32.add (local.get $j) (i32.const 1))) (local.get $m))))
      (local.set $a (i32.add (local.get $a) (local.get $row)))
      (br_if $rows (i32.lt_u (local.tee $i (i32.add (local.get $i) (i32.const 1))) (local.get $n)))))))
