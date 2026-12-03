import {Config} from '@remotion/cli/config';

// Output contract for the launch film: H.264 (libx264), yuv420p, 1920x1080 @ 60fps.
Config.setCodec('h264');
Config.setPixelFormat('yuv420p');
// Without an explicit colour space, JPEG frames encode as full-range "yuvj420p".
// bt709 gives standard TV-range yuv420p with correct tags.
Config.setColorSpace('bt709');
Config.setVideoImageFormat('jpeg');
Config.setJpegQuality(95);
Config.setCrf(17);
Config.setOverwriteOutput(true);
