/* OpenCV Zoo / MediaPipe palm detector browser adapter.
 * Model and reference decoding: https://github.com/opencv/opencv_zoo/tree/main/models/palm_detection_mediapipe
 * Apache-2.0; see models/LICENSE-palm-detection.txt and models/README.md.
 * All image processing stays in the browser. No diagnostic rendering.
 */
(() => {
    'use strict';
    const SIZE = 192, ANCHOR_COUNT = 2016, MODEL_BYTES = 3905734;
    const MODEL_HASH = '78ff51c38496b7fc8b8ebdb6cc8c1abb02fa6c38427c6848254cdaba57fcce7c';
    const CDN = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/';
    const MODEL_NAME = 'palm_detection_mediapipe_2023feb.onnx';
    const MODEL_URL = 'https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models/palm_detection_mediapipe/' + MODEL_NAME;
    // 24×24 grid with two anchors and 12×12 grid with six anchors per cell.
    const anchors = [];
    for (const [grid, repeats] of [[24,2],[12,6]]) {
        for (let y=0; y<grid; y++) for (let x=0; x<grid; x++) {
            for (let n=0; n<repeats; n++) anchors.push([(x+0.5)/grid,(y+0.5)/grid]);
        }
    }
    async function loadModel() {
        // A locally installed model takes precedence; the official Git LFS media URL is the fallback.
        for (const url of ['./models/' + MODEL_NAME, MODEL_URL]) {
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), 20000);
            try {
                const response = await fetch(url, { signal: controller.signal });
                if (!response.ok) continue;
                const bytes = await response.arrayBuffer();
                if (bytes.byteLength !== MODEL_BYTES) continue; // Reject Git LFS pointer / HTML / partial downloads.
                if (window.crypto?.subtle) {
                    const digest = await crypto.subtle.digest('SHA-256', bytes);
                    const hex = Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2,'0')).join('');
                    if (hex !== MODEL_HASH) continue;
                }
                return bytes;
            } catch (error) { /* Try the next source. */ }
            finally { clearTimeout(timeout); }
        }
        throw new Error('OpenCV Zoo palm model download failed');
    }
    function iou(a,b) {
        const area = o => Math.max(0,o.x2-o.x1)*Math.max(0,o.y2-o.y1);
        const intersection = Math.max(0,Math.min(a.x2,b.x2)-Math.max(a.x1,b.x1))*Math.max(0,Math.min(a.y2,b.y2)-Math.max(a.y1,b.y1));
        return intersection / (area(a)+area(b)-intersection || 1);
    }
    function decode(outputs, transform) {
        const values = Object.values(outputs);
        const regression = values.find(t => t.data?.length === ANCHOR_COUNT*18);
        const scores = values.find(t => t.data?.length === ANCHOR_COUNT);
        if (!regression || !scores) throw new Error('Unexpected palm model output shape');
        const {width,height,scale,left,top} = transform;
        const candidates=[];
        const clamp = v => Math.max(0,Math.min(1,v));
        for (let i=0; i<ANCHOR_COUNT; i++) {
            const score = 1/(1+Math.exp(-scores.data[i]));
            if (!(score >= 0.65)) continue;
            const k=i*18, [ax,ay]=anchors[i];
            const cx=regression.data[k]+ax*SIZE, cy=regression.data[k+1]+ay*SIZE;
            const w=regression.data[k+2], h=regression.data[k+3];
            if (!(w>0 && h>0)) continue;
            const box={x1:clamp((cx-w/2-left)/scale/width),y1:clamp((cy-h/2-top)/scale/height),x2:clamp((cx+w/2-left)/scale/width),y2:clamp((cy+h/2-top)/scale/height),score};
            if (box.x2>box.x1 && box.y2>box.y1) candidates.push(box);
        }
        candidates.sort((a,b)=>b.score-a.score);
        const selected=[];
        for (const box of candidates) {
            if (selected.every(other=>iou(box,other)<0.3)) selected.push(box);
            if (selected.length>=2) break;
        }
        return selected;
    }
    async function create(loadLibrary) {
        if (!window.ort) await loadLibrary(CDN+'ort.min.js');
        if (!window.ort?.InferenceSession) throw new Error('ONNX Runtime Web unavailable');
        // One WASM thread works on static hosting without cross-origin isolation.
        ort.env.wasm.numThreads=1;
        ort.env.wasm.wasmPaths=CDN;
        const model = await loadModel();
        const session = await ort.InferenceSession.create(model,{executionProviders:['wasm'],graphOptimizationLevel:'all'});
        const canvas=document.createElement('canvas');
        canvas.width=canvas.height=SIZE;
        const ctx=canvas.getContext('2d',{willReadFrequently:true});
        if (!ctx) throw new Error('Palm detector canvas unavailable');
        return {
            async detect(video) {
                const width=video.videoWidth,height=video.videoHeight;
                if (!width || !height || video.readyState<2) return [];
                const scale=Math.min(SIZE/width,SIZE/height);
                const resizedW=Math.max(1,Math.floor(width*scale)),resizedH=Math.max(1,Math.floor(height*scale));
                const left=Math.floor((SIZE-resizedW)/2),top=Math.floor((SIZE-resizedH)/2);
                ctx.fillStyle='#000'; ctx.fillRect(0,0,SIZE,SIZE);
                ctx.drawImage(video,left,top,resizedW,resizedH);
                const rgba=ctx.getImageData(0,0,SIZE,SIZE).data;
                const rgb=new Float32Array(SIZE*SIZE*3);
                for(let i=0,j=0;i<rgba.length;i+=4,j+=3){rgb[j]=rgba[i]/255;rgb[j+1]=rgba[i+1]/255;rgb[j+2]=rgba[i+2]/255;}
                const input=new ort.Tensor('float32',rgb,[1,SIZE,SIZE,3]);
                let outputs;
                try {
                    outputs=await session.run({[session.inputNames[0]]:input});
                    return decode(outputs,{width,height,scale,left,top});
                } finally {
                    input.dispose?.();
                    if(outputs) Object.values(outputs).forEach(t=>t.dispose?.());
                }
            }
        };
    }
    window.MemoPalm=Object.freeze({create});
})();
