// Raw PCM has no timestamps. Restore gaps (including a late first packet)
// before decoding for analysis or cutting the source into separate clips.
// async=1 pads/trims instead of stretching. Ignore sub-5 ms timestamp jitter,
// but keep the threshold below the 10 ms resolution of camera sync.
export const SOURCE_AUDIO_CLOCK = 'aresample=async=1:first_pts=0:min_hard_comp=0.005'
