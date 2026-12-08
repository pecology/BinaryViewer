meta:
  id: サンプル-センサーログ
  endian: le
  encoding: ascii
doc: 説明書用のセンサーログ形式
seq:
  - id: header
    type: header
  - id: count
    type: u2
    doc: レコード数
  - id: records
    type: record
    repeat: expr
    repeat-expr: count
types:
  header:
    doc: ファイルヘッダ
    seq:
      - id: magic
        type: u4
        contents: [0x53, 0x4C, 0x4F, 0x47]
        doc: SLOG マジックナンバー
      - id: version
        type: u2
        doc: 形式のバージョン
  record:
    doc: 1回分の計測
    seq:
      - id: sensor-id
        type: u2
        doc: センサー番号
      - id: sensor-temperature
        type: s2
        doc: 温度（0.1℃単位）
      - id: label
        type: str
        size: 8
        doc: 設置場所
