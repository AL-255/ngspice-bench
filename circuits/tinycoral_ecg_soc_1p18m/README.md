# Super-Large-Scale Full-Chip Mixed-Signal SoC Benchmark (`tinycoral_ecg_soc_1p18m`)

**1,180,616 BSIM4 MOSFETs** — Post-APR GlobalFoundries 180nm MCU (`gf180mcuD`) full-chip mixed-signal System-on-Chip integrating:

- **79,303** routed `gf180mcu_fd_sc_mcu7t5v0` digital standard cells (`PicoRV32` RV32EMC CPU + Vector/Matrix NPU coprocessor + 4-port SRAM arbiter + Mode-0 SPI slave + sensor/AFE controller + 52-bit `T/2`-hold scan wrapper + glitch-free clock mux + CTS clock tree),
- **8 × 1 KB (`1024×8`)** transistor-level 6T SRAM macros (`gf180mcu_ocd_ip_sram__sram1024x8m8wm1`, **65,536** 6T bitcells + sense amplifiers + column muxes + decoders),
- **72** foundry padring cells (`gf180mcu_fd_io` digital input, bidirectional, analog, `DVDD`/`DVSS` ESD power clamps, corner & filler cells),
- **1,000 × 560 µm** full transistor-level biomedical analog front-end & ADC hard macro (`ccia_flip_3v3_holter_10b_mim`: chopper-stabilized folded-cascode CCIA, programmable-gain instrumentation stage, right-leg drive amplifier, `> 1 TΩ` pseudo-resistors, 10-bit redundant-radix SAR ADC, 15× `TOP1_DCVS` split-supply level shifters, and synthesized `ecg_dig_ctrl`).

## Files

| Path | Size | Description |
|---|---:|---|
| `circuits/tinycoral_ecg_soc_1p18m/chip_top_xtor.spice` | 6.3 MB | Full routed `chip_top` transistor-level netlist (**1,180,616 MOSFETs**, zero blackboxes) |
| `circuits/tinycoral_ecg_soc_1p18m/chip_top_io_sram_ecg.spice` | 78 KB | Companion full-padring + 8× SRAM + ECG/SAR macro slice (**~735K MOSFETs**) |
| `circuits/tinycoral_ecg_soc_1p18m/ecg_macro_clean.spice` | 276 KB | Full transistor-level `ccia_flip_3v3_holter_10b_mim` analog AFE + 10-bit SAR macro |
| `circuits/tinycoral_ecg_soc_1p18m/sram1024x8m8wm1_clean.spice` | 199 KB | Transistor-level `1024×8` 6T SRAM macro with deterministic bitcell `.ic` (`0`) |
| `circuits/tinycoral_ecg_soc_1p18m/gf180mcu_fd_io_ic.spice` | 162 KB | Foundry `gf180mcu_fd_io` library with RC ESD clamp `.ic` initialization for `uic` |
| `circuits/tinycoral_ecg_soc_1p18m/manifest.json` | 4 KB | Device statistics, top-level port order, internal probe map, and RTL golden reference |
| `decks/soc_tinycoral_ecg_1p18m_probe_50ns.cir` | 4 KB | **50 ns** full-chip `1.18M`-MOSFET KLU probe deck (POR + clock-tree + analog startup) |
| `decks/soc_tinycoral_ecg_1p18m_boot_136us.cir` | 15 KB | **136.4 µs** full-chip `1.18M`-MOSFET end-to-end SPI RISC-V boot, ECG/SAR conversion & `0x0B` status readback hero deck |
| `decks/soc_tinycoral_io_sram_ecg_300ns.cir` | 4 KB | **300 ns** `735K`-MOSFET 8× SRAM + 72 IO pads + ECG/SAR KLU multi-thread scaling deck |

## Running with `ngspice` (KLU)

Ensure `.spiceinit` in the working directory sets HSA compatibility for the GF180MCU BSIM4/resistor models:

```spice
set ngbehavior=hsa
set num_threads=8
set nomoremode
```

Then run from `decks/`:

```sh
cd decks
OMP_NUM_THREADS=8 /path/to/ngspice -b soc_tinycoral_ecg_1p18m_probe_50ns.cir -o probe_50ns.log
```
