Mandarin (zh_CN), Tingting, “明天下午三点开会” — `say -v Tingting -o meeting.aiff '明天下午三点开会' && ffmpeg -v error -i meeting.aiff -af 'adelay=500:all=1,apad=pad_dur=2.5' -ar 16000 -ac 1 -f s16le meeting.pcm`
