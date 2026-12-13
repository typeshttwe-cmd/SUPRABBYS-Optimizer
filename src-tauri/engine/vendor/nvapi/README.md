# NVAPI reference files

Copied unchanged from https://github.com/NVIDIA/nvapi (MIT, see `License.txt` and the SPDX headers):

- `NvApiDriverSettings.h` — driver setting ids, values and defaults used by `src/nvsettings.rs`.
- `nvapi_interface.h` — `nvapi_QueryInterface` ids used by `src/executors/nvapi.rs`.

No binary is vendored: SUPRABBYS loads `nvapi64.dll`, which every NVIDIA display driver installs, at run time.
