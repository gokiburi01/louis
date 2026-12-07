const INTRO_COUNTDOWN = 10, MEMORY_TIME = 15, MEMORY_LENGTH = 20;
// 各セットは40秒。3分コースは4セット、5分コースは7セット。
const EXERCISE_TIME = 40, GOAL_REPS = 15, SCORE_THRESHOLD = 0.3;
// 描画・姿勢推定は端末性能によらず最大30fpsにそろえる。手の推定は十分な判定精度を
// 保てる12.5fpsに限定し、グーパー運動だけが重くなるのを防ぐ。
const TARGET_FPS = 30, FRAME_INTERVAL = 1000 / TARGET_FPS, HAND_INTERVAL = 80;
const $ = (id) => document.getElementById(id);
const setupScreen = $("setupScreen"), loadingScreen = $("loadingScreen"), countdownScreen = $("countdownScreen");
const memoryScreen = $("memoryScreen"), answerScreen = $("answerScreen"), beforeMemoryResultScreen = $("beforeMemoryResultScreen");
const trainingScreen = $("trainingScreen"), resultScreen = $("resultScreen");
const screens = [setupScreen, loadingScreen, countdownScreen, memoryScreen, answerScreen, beforeMemoryResultScreen, trainingScreen, resultScreen];
const heightInput = $("heightInput"), weightInput = $("weightInput"), genderInput = $("genderInput"), ageGroupInput = $("ageGroup");
const startBtn = $("startBtn"), loadingText = $("loadingText"), countdownNumber = $("countdownNumber");
const memoryDigits = $("memoryDigits"), memoryTimer = $("memoryTimer"), memoryAnswerInput = $("memoryAnswerInput");
const submitAnswerBtn = $("submitAnswer"), giveUpBtn = $("giveUpBtn"), beforeRate = $("beforeRate"), beforeCorrect = $("beforeCorrect");
const startTrainingBtn = $("startTrainingBtn"), video = $("video"), canvas = $("canvas"), ctx = canvas.getContext("2d");
const warning = $("warning"), exerciseName = $("exerciseName"), exerciseTarget = $("exerciseTarget"), progressText = $("progressText");
const exerciseGoal = $("exerciseGoal");
const sq = $("sq"), jp = $("jp"), kcal = $("kcal"), fpsValue = $("fpsValue"), resetBtn = $("resetBtn"), endTrainingBtn = $("endTrainingBtn");
const excellentBadge = $("excellentBadge");
const beforeCorrectResult = $("beforeCorrectResult"), beforeRateResult = $("beforeRateResult");
const afterCorrectResult = $("afterCorrectResult"), afterRateResult = $("afterRateResult"), improveRate = $("improveRate");
const resultSquat = $("resultSquat"), resultJump = $("resultJump"), resultKcal = $("resultKcal"), restartBtn = $("restartBtn");

const DEFAULT_SETTINGS = Object.freeze({ duration: "5", restMode: "normal", memoryMode: "same" });
const EXERCISE_CATALOG = {
    grip: { name: "グーパー運動", type: "grip" }, highKnee: { name: "もも上げ", type: "highKnee" },
    squat: { name: "スクワット", type: "squat" }, jump: { name: "ジャンプ", type: "jump" },
    rest: { name: "休憩", type: "rest" }
};
function createTrainingPlan(settings) {
    const types = ["grip", "highKnee", "squat", "jump"];
    if (settings.duration === "5") {
        types.push(...(settings.restMode === "rest" ? ["grip", "rest", "jump"] : ["grip", "highKnee", "squat"]));
    }
    return types.map((type) => ({
        ...EXERCISE_CATALOG[type],
        goal: type === "rest" ? 0 : (type === "jump" && settings.restMode === "rest" ? 8 : GOAL_REPS),
        restAfterGoal: type === "jump" && settings.restMode === "rest"
    }));
}
function readSessionSettings() {
    return Object.freeze({
        duration: $("courseDuration")?.value === "3" ? "3" : "5",
        restMode: $("restMode")?.value === "rest" ? "rest" : "normal",
        memoryMode: $("memoryMode")?.value === "random" ? "random" : "same"
    });
}
let sessionSettings = DEFAULT_SETTINGS;
let exercises = createTrainingPlan(sessionSettings);
let phase = "before", randomDigits = "", beforeMemoryDigits = "";
let beforeCorrectCount = 0, afterCorrectCount = 0, beforeScore = 0, afterScore = 0, improveScore = 0;
let detector = null, handDetector = null, cameraStream = null, running = false;
let gripCount = 0, highKneeCount = 0, squatCount = 0, jumpCount = 0, calorie = 0, currentExercise = 0, completedExercises = 0, remainExerciseTime = EXERCISE_TIME;
let squatState = "UP", kneeState = false, jumpCooldown = 0, prevHipY = null;
let handRequest = null, lastHandDetectionAt = -Infinity;
let palmDetector = null, palmLoading = null, palmRequest = null, palmResult = null, lastPalmDetectionAt = -Infinity;
let gripPhase = "closed", gripPhaseEndsAt = 0, gripPhaseValidated = false, gripStableFrames = 0;
let gripClosedValidated = false, gripStableHandCount = 0, gripLastResultAt = -Infinity;
let countdownTimer = null, memoryTimerId = null, trainingTimer = null, animationId = null, fpsFrame = 0, lastFpsTime = performance.now(), lastInferenceAt = 0;
// メニューと目標はセッション開始時の設定で固定します。
let TOTAL_EXERCISES = exercises.length;
let setCountStart = 0, setIsResting = false;
function activeExercise() { return exercises[currentExercise]; }
function currentGoal() { return activeExercise()?.goal ?? GOAL_REPS; }
function isResting() { return activeExercise()?.type === "rest" || setIsResting; }
let elapsedTraining = 0; // 秒単位で経過時間を管理
let excellentTimer = null;
let trainingSessionId = 0, trainingPreparationId = 0, exercisePreparing = false;

function showScreen(screen) {
    document.querySelectorAll(".screen").forEach((item) => { item.classList.add("hidden"); item.setAttribute("aria-hidden", "true"); });
    screen.classList.remove("hidden"); screen.removeAttribute("aria-hidden");
    window.MemoUI?.screenChanged(screen);
}
function clearTimers() {
    window.MemoUI?.cancelIntro();
    clearInterval(countdownTimer); clearInterval(memoryTimerId); clearInterval(trainingTimer);
    countdownTimer = memoryTimerId = trainingTimer = null;
}
function resetMemory() {
    phase = "before"; randomDigits = beforeMemoryDigits = "";
    beforeCorrectCount = afterCorrectCount = beforeScore = afterScore = improveScore = 0;
    memoryAnswerInput.value = "";
}
function resetTraining() {
    trainingSessionId += 1; exercisePreparing = false;
    running = false; gripCount = highKneeCount = squatCount = jumpCount = calorie = currentExercise = completedExercises = 0;
    remainExerciseTime = EXERCISE_TIME; squatState = "UP"; kneeState = false; jumpCooldown = 0; prevHipY = null;
    // 実行中の推論は完了まで保持し、古い結果はセッションIDで破棄する。
    lastHandDetectionAt = lastPalmDetectionAt = -Infinity; palmResult = null;
    gripStableFrames = gripStableHandCount = 0; gripClosedValidated = gripPhaseValidated = false; gripLastResultAt = -Infinity;
    elapsedTraining = 0; setCountStart = 0; setIsResting = false;
    // 終了ボタンを再有効化（前回の無効化が残らないように）
    try { if (endTrainingBtn) { endTrainingBtn.disabled = false; endTrainingBtn.style.opacity = "1"; } } catch (e) {}
    updateTrainingUI();
}
function updateTrainingUI() {
    sq.textContent = squatCount; jp.textContent = jumpCount; kcal.textContent = calorie.toFixed(1);
    window.MemoUI?.updateLive();
}
function updateResultUI() {
    beforeCorrectResult.textContent = beforeCorrectCount + " / " + MEMORY_LENGTH;
    beforeRateResult.textContent = beforeScore + "%"; afterCorrectResult.textContent = afterCorrectCount + " / " + MEMORY_LENGTH;
    afterRateResult.textContent = afterScore + "%"; improveRate.textContent = (improveScore >= 0 ? "+" : "") + improveScore;
    resultSquat.textContent = squatCount + "回"; resultJump.textContent = jumpCount + "回"; resultKcal.textContent = calorie.toFixed(1) + " kcal";
}
function generateDigits() { return Array.from({ length: MEMORY_LENGTH }, () => Math.floor(Math.random() * 10)).join(""); }
function countCorrect(answer, correct) {
    return Array.from({ length: MEMORY_LENGTH }, (_, index) => answer[index] === correct[index]).filter(Boolean).length;
}

function startApp() {
    clearTimers(); resetMemory(); resetTraining();
    sessionSettings = readSessionSettings(); exercises = createTrainingPlan(sessionSettings); TOTAL_EXERCISES = exercises.length;
    beforeMemoryDigits = randomDigits = generateDigits(); startCountdown();
}
function startAppWrapped() { try { console.log('startApp invoked'); startApp(); } catch (e) { console.error('startApp error', e); throw e; } }
function startCountdown() {
    showScreen(countdownScreen); let seconds = INTRO_COUNTDOWN; countdownNumber.textContent = seconds; window.MemoUI?.countdownTick(seconds);
    countdownTimer = setInterval(() => {
        countdownNumber.textContent = --seconds; window.MemoUI?.countdownTick(seconds);
        if (seconds <= 0) { clearInterval(countdownTimer); countdownTimer = null; startMemory(); }
    }, 1000);
}
function startMemory() {
    showScreen(memoryScreen);
    if (window.MemoUI) window.MemoUI.renderDigits(randomDigits);
    else memoryDigits.textContent = randomDigits.slice(0, 10) + "\n" + randomDigits.slice(10);
    let seconds = MEMORY_TIME; memoryTimer.textContent = seconds; window.MemoUI?.memoryTick(seconds);
    memoryTimerId = setInterval(() => {
        memoryTimer.textContent = --seconds; window.MemoUI?.memoryTick(seconds);
        if (seconds <= 0) { clearInterval(memoryTimerId); memoryTimerId = null; showAnswer(); }
    }, 1000);
}
function showAnswer() { memoryAnswerInput.value = ""; showScreen(answerScreen); memoryAnswerInput.focus({ preventScroll: true }); }
function submitMemory(giveUp = false) {
    if (answerScreen.classList.contains("hidden")) return;
    const answer = giveUp ? "" : String(memoryAnswerInput.value).replace(/\D/g, "");
    const correct = countCorrect(answer, randomDigits), score = Math.round(correct * 100 / MEMORY_LENGTH);
    if (phase === "before") {
        beforeCorrectCount = correct; beforeScore = score; beforeRate.textContent = score;
        beforeCorrect.textContent = correct + " / " + MEMORY_LENGTH; showScreen(beforeMemoryResultScreen); return;
    }
    afterCorrectCount = correct; afterScore = score; improveScore = afterScore - beforeScore; updateResultUI(); stopCamera(); showScreen(resultScreen); window.MemoUI?.saveResult();
}

async function prepareTraining() {
    const preparation = ++trainingPreparationId;
    showScreen(loadingScreen);
    try {
        loadingText.textContent = "カメラを起動しています…"; await setupCamera(preparation);
        if (preparation !== trainingPreparationId) return;
        loadingText.textContent = "運動を見守るAIを読み込んでいます…"; await ensureTrainingLibraries();
        if (preparation !== trainingPreparationId) return;
        await setupDetector();
        if (preparation !== trainingPreparationId) return;
        await setupHandDetector();
        if (preparation !== trainingPreparationId) return;
        startTraining();
    } catch (error) {
        if (preparation !== trainingPreparationId) return;
        stopCamera();
        console.error("トレーニングの準備に失敗しました", error);
        loadingText.textContent = "カメラまたはAIを開始できませんでした。カメラの許可と通信状態を確認して、もう一度お試しください。";
        window.MemoUI?.loadingFailed();
    }
}
function cancelPreparation() {
    trainingPreparationId += 1; stopCamera(); showScreen(beforeMemoryResultScreen);
}
async function setupCamera(preparation = trainingPreparationId) {
    if (cameraStream) return;
    if (!navigator.mediaDevices?.getUserMedia) throw new Error("このブラウザはカメラに対応していません");
    const acquiredStream = await navigator.mediaDevices.getUserMedia({
        video: {
            facingMode: "user",
            // 高解像度の入力は推論量を大きく増やすため、運動判定に十分なVGA/30fpsを要求する。
            width: { ideal: 640, max: 640 }, height: { ideal: 480, max: 480 },
            frameRate: { ideal: TARGET_FPS, max: TARGET_FPS }
        },
        audio: false
    });
    if (preparation !== trainingPreparationId) {
        acquiredStream.getTracks().forEach((track) => track.stop());
        throw new DOMException("準備が中止されました", "AbortError");
    }
    cameraStream = acquiredStream;
    video.srcObject = cameraStream;
    await new Promise((resolve, reject) => {
        video.onloadedmetadata = async () => {
            try {
                await video.play(); canvas.width = video.videoWidth || 640; canvas.height = video.videoHeight || 480; resolve();
            } catch (error) { reject(error); }
        };
        video.onerror = reject;
    });
}
// カメラを使う段階でのみ読み込む。失敗したURLは再試行できます。
const libraryLoads = new Map();
function loadLibrary(url) {
    if (libraryLoads.has(url)) return libraryLoads.get(url);
    const promise = new Promise((resolve, reject) => {
        const script = document.createElement("script");
        let timer;
        const fail = () => { clearTimeout(timer); script.remove(); libraryLoads.delete(url); reject(new Error("AIライブラリを読み込めませんでした")); };
        script.src = url; script.async = true;
        script.onload = () => { clearTimeout(timer); resolve(); };
        script.onerror = fail;
        timer = setTimeout(fail, 30000);
        document.head.append(script);
    });
    libraryLoads.set(url, promise); return promise;
}
async function ensureTrainingLibraries() {
    if (!window.tf) await loadLibrary("https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@4.10.0");
    if (!window.poseDetection) await loadLibrary("https://cdn.jsdelivr.net/npm/@tensorflow-models/pose-detection");
    if (!window.Hands) await loadLibrary("https://cdn.jsdelivr.net/npm/@mediapipe/hands/hands.js");
}
async function setupDetector() {
    if (detector) return;
    if (!window.tf || !window.poseDetection) throw new Error("MoveNetの読み込みに失敗しました");
    await tf.setBackend("webgl"); await tf.ready();
    detector = await poseDetection.createDetector(poseDetection.SupportedModels.MoveNet, { modelType: poseDetection.movenet.modelType.SINGLEPOSE_LIGHTNING });
}
async function setupHandDetector() {
    if (handDetector) return;
    if (!window.Hands) throw new Error("手の検出AIの読み込みに失敗しました");
    handDetector = new Hands({ locateFile: (file) => `https://cdn.jsdelivr.net/npm/@mediapipe/hands/${file}` });
    handDetector.setOptions({
        maxNumHands: 2,
        modelComplexity: 1,
        minDetectionConfidence: 0.55,
        minTrackingConfidence: 0.65,
        selfieMode: false
    });
    handDetector.onResults((results) => {
        if (handRequest) handRequest.results = results;
    });
}
function startTraining() {
    trainingSessionId += 1; showScreen(trainingScreen); running = true; fpsFrame = 0; lastFpsTime = performance.now(); lastInferenceAt = 0; startExercise();
    animationId = requestAnimationFrame(poseLoop);
}
async function startExercise() {
    const session = trainingSessionId; exercisePreparing = true;
    const exercise = activeExercise();
    remainExerciseTime = EXERCISE_TIME; setIsResting = false;
    setCountStart = totalCountFor(exercise.type);
    // 判定途中の姿勢やクールダウンを次のセットへ持ち越さない。
    squatState = "UP"; kneeState = false; jumpCooldown = 0; prevHipY = null;
    exerciseName.textContent = exercise.name;
    window.MemoUI?.exerciseChanged(exercise);
    if (window.MemoUI) {
        const ready = await window.MemoUI.introduceExercise(exercise);
        if (!ready || !running || session !== trainingSessionId) return;
    }
    exercisePreparing = false;
    if (exercise.type === "grip") {
        gripPhase = "closed"; gripPhaseEndsAt = performance.now() + 5000;
        gripPhaseValidated = gripClosedValidated = false;
        gripStableFrames = gripStableHandCount = 0; gripLastResultAt = -Infinity;
        lastHandDetectionAt = lastPalmDetectionAt = -Infinity; palmResult = null;
        // 追加モデルは任意の補助。読み込み失敗で既存の運動を止めない。
        ensurePalmDetector();
    }
    updateExerciseGoal(); updateExerciseInstruction();
    window.MemoUI?.trainingTick();
    clearInterval(trainingTimer);
    trainingTimer = setInterval(() => {
        remainExerciseTime -= 1; elapsedTraining += 1;
        if (exercise.type === "grip" && !isResting()) updateGripPhase(performance.now());
        updateExerciseInstruction(); window.MemoUI?.trainingTick();
        if (remainExerciseTime <= 0) nextExercise();
    }, 1000);
}
function updateExerciseInstruction() {
    if (isResting()) {
        exerciseTarget.textContent = "ゆっくり呼吸して、ひと休み。";
        exerciseTarget.classList.remove("openHand");
    } else if (activeExercise().type === "grip") updateGripInstruction();
    else {
        exerciseTarget.textContent = "残り " + remainExerciseTime + " 秒";
        exerciseTarget.classList.remove("openHand");
    }
}
function nextExercise() {
    clearInterval(trainingTimer); trainingTimer = null; completedExercises += 1;
    if (completedExercises >= TOTAL_EXERCISES) { finishTraining(); return; }
    currentExercise += 1; startExercise();
}
function finishTraining() {
    if (!running) return;
    trainingSessionId += 1; exercisePreparing = false;
    clearTimers(); running = false; cancelAnimationFrame(animationId); stopCamera();
    randomDigits = sessionSettings.memoryMode === "random" ? generateDigits() : beforeMemoryDigits;
    phase = "after"; startCountdown();
}

function showWarning(message) {
    if (warning.textContent !== message) warning.textContent = message;
    warning.style.display = message ? "block" : "none";
}
function isFullBodyVisible(points) {
    return [0,5,6,11,12,13,14,15,16].every((index) => points[index]?.score >= SCORE_THRESHOLD);
}
async function poseLoop(now = performance.now()) {
    if (!running) return;
    if (exercisePreparing) { animationId = requestAnimationFrame(poseLoop); return; }
    if (now - lastInferenceAt < FRAME_INTERVAL) {
        animationId = requestAnimationFrame(poseLoop);
        return;
    }
    lastInferenceAt = now;
    if (isResting()) {
        drawCamera(); showWarning(""); updateFPS();
        animationId = requestAnimationFrame(poseLoop); return;
    }
    // グーパーに全身姿勢は不要。手だけで判定し、MoveNetの負荷も省く。
    if (activeExercise()?.type === "grip") {
        drawCamera(); requestHandDetection(); updateTrainingUI(); updateFPS();
        animationId = requestAnimationFrame(poseLoop); return;
    }
    const inferenceSession = trainingSessionId, inferenceSet = currentExercise;
    try {
        const poses = await detector.estimatePoses(video);
        if (!running || inferenceSession !== trainingSessionId) return;
        if (inferenceSet !== currentExercise || exercisePreparing) { animationId = requestAnimationFrame(poseLoop); return; }
        drawCamera();
        if (!poses.length) showWarning("人物を検出できません");
        else if (!isFullBodyVisible(poses[0].keypoints)) showWarning("全身が画面に入る位置へ移動してください");
        else { showWarning(""); executeExercise(poses[0].keypoints); }
        updateTrainingUI(); updateFPS();
    } catch (error) { console.error("姿勢推定に失敗しました", error); }
    if (running) animationId = requestAnimationFrame(poseLoop);
}
function drawCamera() { ctx.save(); ctx.translate(canvas.width, 0); ctx.scale(-1, 1); ctx.drawImage(video, 0, 0, canvas.width, canvas.height); ctx.restore(); }
function executeExercise(points) {
    if (exercisePreparing || isResting()) return;
    switch (exercises[currentExercise].type) {
        case "highKnee": detectHighKnee(points); break;
        case "squat": detectSquat(points); break; case "jump": detectJump(points); break;
    }
    updateExerciseGoal();
}
function totalCountFor(type) {
    switch (type) {
        case "grip": return gripCount;
        case "highKnee": return highKneeCount;
        case "squat": return squatCount;
        case "jump": return jumpCount;
        default: return 0;
    }
}
function currentExerciseCount() { return Math.max(0, totalCountFor(activeExercise()?.type) - setCountStart); }
function updateExerciseGoal() {
    const exercise = activeExercise(), count = currentExerciseCount(), goal = currentGoal();
    if (exercise.restAfterGoal && count >= goal && !setIsResting) {
        setIsResting = true; showWarning(""); updateExerciseInstruction();
        window.MemoUI?.restStarted();
    }
    let goalText;
    if (exercise.type === "rest") goalText = "このセットは40秒間の休憩です";
    else if (setIsResting) goalText = "目標 " + goal + "回クリア！ 残り時間は休憩です";
    else if (count >= goal) goalText = "クリア！ " + count + "回　そのまま続けてもよいです";
    else goalText = "目標 " + goal + "回　現在 " + count + "回";
    if (exerciseGoal.textContent !== goalText) exerciseGoal.textContent = goalText;
    exerciseGoal.classList.toggle("isCleared", exercise.type !== "rest" && count >= goal);
    window.MemoUI?.updateLive();
}

function getAngle(a, b, c) {
    const ab = { x: a.x - b.x, y: a.y - b.y }, cb = { x: c.x - b.x, y: c.y - b.y };
    const size = Math.hypot(ab.x, ab.y) * Math.hypot(cb.x, cb.y);
    return size ? Math.acos(Math.max(-1, Math.min(1, (ab.x * cb.x + ab.y * cb.y) / size))) * 180 / Math.PI : 180;
}
function detectSquat(points) {
    const [hip,knee,ankle] = [points[11],points[13],points[15]];
    if (![hip,knee,ankle].every((point) => point.score >= SCORE_THRESHOLD)) return;
    const angle = getAngle(hip,knee,ankle);
    if (squatState === "UP" && angle < 100) squatState = "DOWN";
    if (squatState === "DOWN" && angle > 160) { squatState = "UP"; squatCount += 1; calorie += 0.32; }
}
function detectJump(points) {
    const hip = points[11]; if (hip.score < SCORE_THRESHOLD) return;
    // 肩と腰の差から胴体高さを推定し、閾値を体格に応じて決定する
    const sL = points[5], sR = points[6];
    let torso = 100;
    if ((sL?.score ?? 0) > 0 || (sR?.score ?? 0) > 0) {
        const shoulderY = ((sL?.y || 0) + (sR?.y || 0)) / ((sL?.y ? 1 : 0) + (sR?.y ? 1 : 0) || 1);
        torso = Math.abs(shoulderY - hip.y) || torso;
    }
    const threshold = Math.max(20, torso * 0.12); // 胴体高さの12% または 20px の大きい方

    if (prevHipY === null) { prevHipY = hip.y; return; }
    if (jumpCooldown > 0) { jumpCooldown -= 1; prevHipY = hip.y; return; }
    // 上方向への急激な移動を検出（画面Yは上が小さい）
    if (prevHipY - hip.y > threshold) {
        jumpCount += 1; calorie += 0.45;
        jumpCooldown = Math.round(TARGET_FPS * 0.5); // 約0.5秒のクールダウン
        showExcellent();
    }
    prevHipY = hip.y;
}

function showExcellent() {
    if (!excellentBadge) return;
    try { clearTimeout(excellentTimer); } catch (e) {}
    window.MemoUI?.excellent();
    excellentBadge.style.display = "block";
    excellentTimer = setTimeout(() => { excellentBadge.style.display = "none"; excellentTimer = null; }, 1500);
}
// 推論結果は取得した時点のセット・フェーズにだけ適用する。
function gripContext(now = performance.now()) {
    return { session: trainingSessionId, set: currentExercise, phaseEnd: gripPhaseEndsAt, at: now };
}
function isCurrentGrip(context) {
    return running && !exercisePreparing && activeExercise()?.type === "grip" &&
        context.session === trainingSessionId && context.set === currentExercise &&
        context.phaseEnd === gripPhaseEndsAt && performance.now() < gripPhaseEndsAt;
}
function ensurePalmDetector() {
    if (palmDetector || palmLoading || !window.MemoPalm) return;
    palmLoading = window.MemoPalm.create(loadLibrary).then(detector => { palmDetector = detector; })
        .catch(error => { console.warn("補助手検出を利用できません。既存の手検出を継続します。", error); })
        .finally(() => { palmLoading = null; });
}
function requestPalmDetection(context) {
    if (!palmDetector || palmRequest || context.at - lastPalmDetectionAt < 400) return;
    lastPalmDetectionAt = context.at;
    palmRequest = context;
    // detect() は await より前に映像を小さな内部キャンバスへ転写する。
    palmDetector.detect(video).then(boxes => {
        if (isCurrentGrip(context)) palmResult = { ...context, boxes };
    }).catch(error => {
        palmResult = null; console.warn("補助手検出に失敗しました", error);
    }).finally(() => { if (palmRequest === context) palmRequest = null; });
}
function requestHandDetection() {
    const now = performance.now();
    if (!handDetector || handRequest || now - lastHandDetectionAt < HAND_INTERVAL || video.readyState < 2) return;
    const request = gripContext(now);
    if (!isCurrentGrip(request)) return;
    lastHandDetectionAt = now;
    handRequest = request;
    requestPalmDetection(request);
    Promise.resolve().then(() => handDetector.send({ image: video })).then(() => {
        if (!isCurrentGrip(request)) return;
        if (performance.now() - request.at > 700) { gripStableFrames = 0; return; }
        const results = request.results || {};
        const hands = results.multiHandLandmarks || [];
        const world = results.multiHandWorldLandmarks || [];
        const boxes = palmResult && palmResult.session === request.session && palmResult.set === request.set &&
            palmResult.phaseEnd === request.phaseEnd && Math.abs(palmResult.at - request.at) <= 450 ? palmResult.boxes : [];
        detectGrip(hands, world, boxes, request.at);
    }).catch(error => {
        if (isCurrentGrip(request)) { gripStableFrames = 0; showWarning("手の認識を再試行しています"); }
        console.warn("手の検出に失敗しました", error);
    }).finally(() => { if (handRequest === request) handRequest = null; });
}
function distance3(a, b) { return Math.hypot(a.x-b.x, a.y-b.y, a.z-b.z); }
function angle3(a, b, c) {
    const ab = [a.x-b.x, a.y-b.y, a.z-b.z], cb = [c.x-b.x, c.y-b.y, c.z-b.z];
    const size = Math.hypot(...ab) * Math.hypot(...cb);
    return size > 1e-9 ? Math.acos(Math.max(-1, Math.min(1, ab.reduce((sum, v, i) => sum + v*cb[i], 0)/size))) * 180 / Math.PI : NaN;
}
function handGesture(landmarks, worldLandmarks) {
    // ワールド座標が取得できれば3Dの関節角度を使用。2D座標の縦横比の歪みも補正する。
    const valid = points => Array.isArray(points) && points.length >= 21 && points.slice(0,21).every(p => p && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z));
    const aspect = (video.videoWidth || 640) / (video.videoHeight || 480);
    const points = valid(worldLandmarks) ? worldLandmarks : valid(landmarks) ? landmarks.map(p => ({ x:p.x*aspect, y:p.y, z:p.z*aspect })) : null;
    if (!points || distance3(points[0],points[9]) < 1e-6) return "unknown";
    let straight = 0, curled = 0;
    for (const [m,p,d,t] of [[5,6,7,8],[9,10,11,12],[13,14,15,16],[17,18,19,20]]) {
        const [base,pip,dip,tip] = [points[m],points[p],points[d],points[t]];
        const length = distance3(base,pip)+distance3(pip,dip)+distance3(dip,tip);
        if (length < 1e-6) continue;
        const reach = distance3(base,tip)/length;
        const a = angle3(base,pip,dip), b = angle3(pip,dip,tip);
        if (a >= 150 && b >= 145 && reach >= 0.86) straight++;
        else if ((a <= 130 || b <= 125) && reach <= 0.78) curled++;
    }
    if (straight >= 3 && curled === 0) return "open";
    if (curled >= 3 && straight === 0) return "closed";
    return "unknown";
}
function detectGrip(hands, world, palms, at) {
    // 補助モデルが2つの手のひらを検出したのに指認識が1つだけの場合は保留。
    // 握り拳などで補助モデルが検出できない場合は既存の指認識だけで継続する。
    if (!hands.length || (palms.length >= 2 && hands.length < 2)) {
        gripStableFrames = gripStableHandCount = 0;
        showWarning(hands.length ? "両手が映る位置で行ってください" : "手が映っていません。カメラの前で両手を前に出してください");
        return;
    }
    const states = hands.map((hand,i) => handGesture(hand,world[i]));
    if (states.every(state => state === gripPhase)) {
        if (gripStableHandCount !== hands.length || at - gripLastResultAt > 450) gripStableFrames = 0;
        gripStableHandCount = hands.length;
        gripLastResultAt = at;
        gripStableFrames++;
        if (gripStableFrames >= (hands.length >= 2 ? 3 : 5)) gripPhaseValidated = true;
        showWarning("");
    } else {
        gripStableFrames = gripStableHandCount = 0;
        showWarning(gripPhase === "closed" ? "手をしっかり握ってください" : "指を大きく開いてください");
    }
}
function updateGripInstruction() {
    const remaining = Math.max(0, Math.ceil((gripPhaseEndsAt - performance.now()) / 1000));
    const instruction = gripPhase === "closed" ? "握ってください" : "手を開いてください";
    exerciseTarget.textContent = `${instruction}（あと ${remaining} 秒）`;
    exerciseTarget.classList.toggle("openHand", gripPhase === "open");
}
function updateGripPhase(now) {
    if (exercises[currentExercise]?.type !== "grip") return;
    while (now >= gripPhaseEndsAt) {
        if (gripPhase === "closed") gripClosedValidated = gripPhaseValidated;
        else {
            if (gripClosedValidated && gripPhaseValidated) { gripCount += 1; calorie += 0.02; }
            gripClosedValidated = false;
        }
        gripPhase = gripPhase === "closed" ? "open" : "closed";
        gripPhaseEndsAt += 5000;
        gripPhaseValidated = false; gripStableFrames = gripStableHandCount = 0; gripLastResultAt = -Infinity; palmResult = null;
        showWarning("");
        updateExerciseGoal();
    }
    updateGripInstruction();
}
function detectHighKnee(points) {
    const [hip,knee] = [points[11],points[13]];
    if (![hip,knee].every((point) => point.score >= SCORE_THRESHOLD)) return;
    if (knee.y < hip.y && !kneeState) { kneeState = true; highKneeCount += 1; calorie += 0.05; }
    if (knee.y > hip.y) kneeState = false;
}
function updateFPS() {
    fpsFrame += 1; const now = performance.now();
    if (now - lastFpsTime >= 1000) { fpsValue.textContent = Math.round(fpsFrame * 1000 / (now - lastFpsTime)); fpsFrame = 0; lastFpsTime = now; }
}
function stopCamera() {
    cameraStream?.getTracks().forEach((track) => track.stop()); cameraStream = null; video.srcObject = null;
}
function restartApp() {
    trainingPreparationId += 1;
    clearTimers(); running = false; cancelAnimationFrame(animationId); stopCamera(); resetMemory(); resetTraining();
    beforeRate.textContent = "0"; beforeCorrect.textContent = "0 / " + MEMORY_LENGTH; updateResultUI(); showScreen($("homeScreen"));
}

startBtn.addEventListener("click", startApp);
submitAnswerBtn.addEventListener("click", () => submitMemory(false));
giveUpBtn.addEventListener("click", () => submitMemory(true));
memoryAnswerInput.addEventListener("keydown", (event) => { if (event.key === "Enter" && !event.isComposing) submitMemory(false); });
startTrainingBtn.addEventListener("click", prepareTraining);
resetBtn.addEventListener("click", restartApp);
// トレーニング中に終了して最後の記憶テストへスキップする
if (endTrainingBtn) {
    const endHandler = (ev) => {
        ev.preventDefault();
        if (!running) return;
        // 二重押下を防ぐ
        endTrainingBtn.disabled = true;
        endTrainingBtn.style.opacity = "0.7";
        finishTraining();
    };
    endTrainingBtn.addEventListener("click", endHandler);

}

// 記憶テストの数字や表示テキストの通常のコピー操作を防ぐ。入力・貼り付け・CSV出力は維持。
document.addEventListener("copy", event => event.preventDefault(), true);
document.addEventListener("cut", event => event.preventDefault(), true);
