# TaBello · Audit tecnico e guida alle novità

La [seconda fase](guitar-plus-it.md) documenta Guitar+, i controlli 3D e la lettura delle tab a 360p.

Revisione di partenza [798a2d7](https://github.com/JackF007/taBello/tree/798a2d77d09541d79ca48f89230a552290d2a222). Risultati per brano, conteggi, memoria e tempi delle singole prove sono nei file [prima](measurements/before.json) e [dopo](measurements/after.json).

## Come provare le funzioni

1. Apri **Transcribe**, scegli lo strumento e carica un brano o un esempio. Per una chitarra già sola lascia spento **Isolate**. L'isolamento richiede il modello opzionale e può eliminare anche parte del segnale utile.
2. In **Neck**, premi **3D**. **Full** mostra lo strumento intero, **Neck** l'intera tastiera e **Follow** segue la posizione suonata. Trascina per ruotare, usa la rotella per lo zoom, trascina col tasto destro per spostare la vista. La freccia circolare ripristina la camera. Il pulsante 3D riporta al manico 2D dove puoi scegliere le diteggiature alternative.
3. Con **Follow** o **Follow frets** usa le frecce per fermarti sull'attacco precedente o successivo. **Next** anticipa corda e tasto della prossima nota o accordo. Le note simultanee si spostano insieme. Il numero sul segnaposto è relativo al capotasto, i numeri del manico sono assoluti. Lo zero indica una corda a vuoto.
4. Premi il numero della battuta per ripeterla, oppure spostati sulla barra di avanzamento e imposta **A**, poi **B**. La frase minima è una semicroma. Confronta **Original**, **Transcription** e, quando disponibile, **Track**. Il cambio di sorgente conserva posizione musicale e intervallo a spartito invariato.
5. Con il loop attivo premi **Build speed** e **Play**. La prima ripetizione parte al 60% se stavi suonando a velocità normale o superiore. Se avevi già rallentato conserva la tua velocità. Ogni giro aggiunge 5 punti fino al 100%. **Clear loop** interrompe la progressione. Il metronomo e il conteggio iniziale sono disponibili nella sintesi.

Il video allegato, in particolare la dimostrazione attorno a 6 min 34 s, ha guidato le tre inquadrature, i segnaposto sincronizzati e il confronto tra suoni. Lo strumento è generato localmente con Three.js e le misure dei tasti seguono il temperamento equabile. Ci sono modelli per chitarra, basso a quattro o cinque corde e ukulele. Il 3D rappresenta le note dello spartito, senza stimare quale dito della mano usare. Il modulo si carica su richiesta, aggiorna la scena quando serve e torna alla vista 2D se manca WebGL 2. L'app non usa asset del video.

## Accuratezza musicale

Prima delle modifiche sono stati eseguiti `npm run benchmark`, `npm run measure` e la profilazione esterna delle fasi sui tre ingressi. Una seconda selezione di 12 tracce è stata confrontata successivamente con un'esportazione intatta della stessa revisione. Sensibilità normale, microfono mono, chitarra standard, senza isolamento né suggerimenti video. La media è per brano. Per associare due note servono identica altezza MIDI e attacchi entro 50 ms, con associazione univoca. La metrica di corda considera le note abbinate e collocate. Con le note di riferimento misura la sola diteggiatura.

| Metrica | 12 iniziali prima | Dopo | 12 di verifica prima | Dopo |
|---|---:|---:|---:|---:|
| Precisione | 85,51% | 85,51% | 83,21% | 83,21% |
| Richiamo | 77,98% | 77,98% | 73,26% | 73,26% |
| F1 note | 80,82% | 80,82% | 76,19% | 76,19% |
| F1 con fine nota | 54,65% | 54,65% | 49,21% | 49,21% |
| Corda corretta | 59,40% | **62,47%** | 57,85% | **60,54%** |
| Corda con note di riferimento | 60,67% | 63,07% | 65,99% | 67,36% |
| Frammenti per nota | 1,071 | 1,071 | 1,150 | 1,150 |
| Errore ritmico medio delle mediane | 21,8 ms | 21,8 ms | 28,9 ms | 28,9 ms |
| Accordi negli accompagnamenti | 56,55% | 56,55% | 74,48% | 74,48% |

Su 24 tracce, la scelta della corda migliora in 15, resta uguale in 5 e peggiora in 4. La perdita maggiore è di 5,63 punti su `00_Rock1-130-A_solo`. La nuova penalità evita di interrompere una nota ancora viva sulla stessa corda quando entra quella successiva. Rimane possibile preferire uno spostamento breve, una ripetizione o un legato. Una diteggiatura suonabile può differire da quella annotata.

La criticità principale rimane la durata. Il secondo F1 richiede che la fine cada entro il maggiore tra 50 ms e il 20% della durata annotata. Sulle prime 12 tracce le 198 note senza corrispondenza sono classificate euristicamente in 58 riattacchi, 17 vicine, 43 armoniche e 80 altre. Abbassare indiscriminatamente le soglie ha peggiorato F1 in una prova fino all'80,46%. Le soglie predefinite restano invariate.

Tutte le tracce riguardano il chitarrista 00. Il secondo gruppo amplia i generi, senza verificare la generalizzazione ad altri esecutori. Mancano ancora misure annotate equivalenti per basso e ukulele e una verifica percettiva del suono.

## Tempi per fase

Linux, Node 24.22.3, quota 2 vCPU e 8 GiB. FFmpeg locale, Basic Pitch 1.0.1 su TensorFlow.js WASM, MediaPipe su CPU e ONNX Runtime Web con 2 thread per HTDemucs 6s FP32. Tutti gli ingressi durano circa 5 secondi. Il primo è l'inizio di Romance, il secondo è l'estratto dell'allegato da 394 a 399 s con tab scura, il terzo è il riquadro della chitarra senza tab dello stesso estratto. Gli ultimi due condividono l'audio per isolare il costo della visione. Non sono due esecuzioni musicali indipendenti.

In ogni cella **prima → dopo**. Tempi in millisecondi, una prova a freddo per combinazione. Il controllo riporta l'analisi del mix prima dell'isolamento e quella del mono dopo la conversione. Senza Demucs si controlla solo il mono. Il trattino indica una fase saltata.

| Sorgente | Isolamento | Estrazione | Controllo mix | Demucs | Controllo mono | Basic Pitch | Pulizia | Arrangiamento |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| Audio | No | 45 → 39 | — | — | 25 → 19 | 1.047 → 994 | 70 → 57 | 7 → 9 |
| Con tab | No | 23 → 33 | — | — | 22 → 21 | 919 → 1.062 | 68 → 52 | 7 → 8 |
| Solo chitarra | No | 34 → 23 | — | — | 30 → 28 | 1.039 → 862 | 76 → 53 | 11 → 8 |
| Audio | Sì | 59 → 52 | 16 → 18 | 10.315 → 12.358 | 9 → 10 | 1.034 → 1.074 | 61 → 51 | 6 → 7 |
| Con tab | Sì | 49 → 43 | 39 → 17 | 9.481 → 11.283 | 15 → 14 | 887 → 1.125 | 72 → 101 | 7 → 7 |
| Solo chitarra | Sì | 28 → 27 | 15 → 16 | 13.673 → 18.759 | 13 → 29 | 1.672 → 1.295 | 170 → 77 | 21 → 6 |

Basic Pitch include inizializzazione, ricerca del metronomo e inferenza. La pulizia include estrazione eventi, verifica delle note e distinzione arco/pizzicato. L'arrangiamento include stima del tempo e diteggiatura standard, con finestre della mano dove disponibili. L'isolamento misura la sola parte chitarra inclusa la riduzione a 22,05 kHz. Non comprende il salvataggio FLAC delle altre parti. Le misure non includono il rendering dello spartito, l'avvio di Electron o il tempo di download.

| Profilo | Scansione video complessiva | Worker tab | Worker manico | Fotogrammi con tab | Finestre mano | Battute sincronizzate |
|---|---:|---:|---:|---:|---:|---:|
| Audio | — | — | — | — | — | — |
| Con tab | 2.538 → 2.333 | 293 → 311 | 302 → 347 | 0 → 3–4 | 0 → 0 | 0 → 0 |
| Solo chitarra | 1.972 → 1.748 | 89 → 37 | 322 → 252 | 0 → 0 | 3 → 3 | 0 → 0 |

Mediane di tre scansioni per video con Chromium headless, pagina nuova, modello della mano e worker reali. Il totale include decodifica, attesa dei fotogrammi e MediaPipe. I due worker lavorano in parallelo e il loro tempo comprende andata e ritorno dei messaggi. Il worker manico individua la tastiera, mentre MediaPipe elabora le dita nel renderer. Le durate dei worker non vanno sommate al totale. Anche audio e video possono procedere in parallelo nell'app.

Sull'allegato il nuovo lettore trova la tab in 3–4 fotogrammi su 9. Il ritaglio, lo zoom e il riquadro del presentatore lasciano pochi riferimenti temporali. Il lettore richiede almeno quattro battute sincronizzate. Il risultato rimane audio. Rilevare la griglia non dimostra l'esattezza dei numeri. Sul ritaglio senza tab si trovano tre osservazioni della mano, ma la posizione oscilla tra la zona dei tasti 3–4 e quella dei tasti 12–13 a seconda del campionamento, già nella versione di partenza. Per questa ragione la mano incide sul costo della diteggiatura, senza imporre le altezze. Mancano annotazioni manuali di questi fotogrammi.

### Risorse e stabilità

| Profilo | CPU processo, secondi | Picco RSS, MiB | Note rilevate |
|---|---:|---:|---:|
| Audio | 1,52 → 1,39 | 474 → 503 | 21 → 21 |
| Con tab | 1,34 → 1,50 | 498 → 453 | 17 → 17 |
| Solo chitarra | 1,50 → 1,33 | 507 → 482 | 17 → 17 |
| Audio isolato | 20,94 → 24,22 | 1.547 → 1.529 | 10 → 10 |
| Con tab, isolato | 19,59 → 23,18 | 1.515 → 1.500 | 16 → 16 |
| Solo chitarra, isolato | 23,11 → 24,20 | 1.570 → 1.531 | 16 → 16 |

I valori provengono dal processo Node con vite-node. La CPU somma utente e sistema sui thread, il picco RSS include il bootstrap ed esclude il processo FFmpeg e Chromium. Nei JSON `cpu` è in microsecondi e `rss` in KiB. I conteggi sul materiale privo di annotazioni misurano la stabilità. `npm run measure` non calcola un F1.

- **Demucs resta il costo principale.** Un solo blocco di 7,8 s supera la durata dei clip. Le tre misure con isolamento sono peggiorate sotto carico variabile. Una ripetizione consecutiva, a macchina libera, sul profilo con tab dà 10,59 → 10,16 s per Demucs e circa 1.535 MiB in entrambi i casi. Non si può concludere che la separazione sia più veloce. Il ricampionamento progressivo elimina il buffer mono completo a 44,1 kHz, circa 101 MiB teorici per 10 minuti, esclusi i piccoli buffer di lavoro.
- **Prova consecutiva su 45 s di Romance, senza isolamento.** Il tempo delle fasi audio e arrangiamento scende da 7,20 a 5,29 s, di cui 1,80 → 0,29 s per estrazione eventi e pulizia. Stesso conteggio di 165 note. Picco RSS 548 → 496 MiB. È una singola coppia di prove.
- **TensorFlow.js.** In un processo riutilizzato per un riscaldamento di 5 secondi e le 12 tracce, i tensori vivi passavano da 293 a 2.309. Ora sono 245 dopo ogni ingresso. A fine sequenza `tf.memory().numBytes` passa da 317.297.384 a 742.392 byte. È la memoria dei tensori, distinta dal totale del processo. L'app chiude il processo a fine lavoro. Il beneficio atteso è soprattutto durante brani lunghi e benchmark ripetuti.

## Interventi in ordine di priorità

| Priorità e rischio | Area verificata | Modifica e verifica |
|---|---|---|
| 1 · alto impatto, rischio basso | `src/main/projects.ts`, pagine Transcribe e Project | Protezione delle modifiche già salvate durante una scansione tardiva. Esito mostrato in base alla risposta effettiva. Test di persistenza, versioni e rifiuto della sovrascrittura. |
| 2 · alto impatto, rischio medio | `src/main/transcription` | Inferenza a finestre con rilascio dei tensori, ordinamento dei picchi residui una volta sola. Verifica contro l'SDK su dati seminati, confronto delle note sulle 12 tracce, regressione memoria. I nomi delle uscite e le finestre dipendono da Basic Pitch 1.x. Ripetere il confronto prima di aggiornare il modello. |
| 3 · alto impatto, rischio medio | `src/main/separation` e worker | Viste delle maschere senza copie, filtro FIR progressivo tra i blocchi e calcolo dell'energia del mix solo per gli stem. Verifica su blocchi pari e dispari, toni di prova, separazione reale del basso e apertura di un'altra traccia in Electron. |
| 4 · alto impatto, rischio medio | `src/renderer/src/lib/music` | Penalità per le corde ancora occupate. Confronto con GuitarSet e 18 prove di diteggiatura. Per la tab video ogni attacco audio può confermare una sola nota scritta, con priorità alle altezze esatte. Servono almeno 16 note scritte e il 25% di conferme, con tolleranza finale di 0,4 s e ottava ammessa. |
| 5 · impatto medio, rischio medio | `src/renderer/src/lib/vision` | Contrasto locale per sfondi chiari e scuri, ritaglio ai bordi coperti, mediana per istogramma, scadenza della posizione del manico, analisi lineare dei primi piani. Cache v5, con riuso delle letture v4 utili. Prove su griglie sintetiche e sull'allegato. |
| 6 · alto impatto per lo studio, rischio medio | `ScoreView`, `Fretboard`, `Instrument3D` | Ripetizione per frase e battuta, velocità progressiva, anticipo dell'accordo, viste 2D e 3D. Verificati in Electron il passaggio 60% → 65%, la selezione delle viste e il ritorno alla modifica e all'esportazione. Il 3D è caricato separatamente e non richiede un altro modello ML. |
| 7 · rischio basso | `benchmark/` | Tempi per fase, CPU, RSS e controllo musicale in `measure`. Nuovo `measure:vision` per video locali, con conteggio dei fotogrammi, delle osservazioni e delle battute. |

### Cosa affrontare dopo

1. **Durate e riattacchi.** Confrontare decadimento armonico, attacchi e azione sulla stessa corda in brevi finestre. Valutare F1 con fine nota, richiamo e frammentazione separatamente per solo e accompagnamento su più musicisti. Per basso e ukulele costruire una selezione annotata prima della taratura.
2. **Posizione della mano.** Stimare la confidenza nella posizione assoluta del capotasto e consentire di indicare manualmente un tasto visibile. Segnalare le sole battute incerte nell'editor. Misurare l'errore in tasti e la stabilità tra scansioni su riprese annotate, incluse inquadrature specchiate.
3. **Video didattici.** Aggiungere una selezione manuale facoltativa del riquadro tab e un punto di sincronizzazione. Misurare separatamente cifre lette, errori di corda e scarto temporale. Non abbassare il criterio di conferma senza esempi negativi.
4. **PC con poche risorse.** Profilare interi brani di 3 e 10 minuti con tutti gli stem. Restano da misurare il buffering stereo di FFmpeg, le attivazioni JavaScript, la ricerca di armoniche su molte note, il costo sincrono di MediaPipe nel renderer e la fluidità del 3D su GPU integrate. Valutare un worker dedicato per le mani e una cache per intervalli audio solo dopo queste misure.

## Riproducibilità

GuitarSet di Xi et al. (2018), [dataset originale](https://doi.org/10.5281/zenodo.3371780), CC BY 4.0. Sono stati usati audio microfonico e annotazioni JAMS dal [mirror fissato](https://huggingface.co/datasets/taohu/guitarset/tree/f0eb62f128c93a7e64adba2a0f1d77a7edcac90c/data), primo file Parquet. Nel primo gruppo sono state prese le prime 12 tracce in ordine lessicografico. Per il secondo gruppo usare le 12 coppie JAMS e WAV elencate in `validation.results`, in una directory separata con la stessa struttura. Dati e video sono esclusi dai sorgenti.

Dopo `npm ci` eseguire questi comandi dalla radice del progetto con i percorsi locali appropriati. La variabile `GUITARSET_DIR` è necessaria, altrimenti il benchmark salta il test. Il comando video usa Chromium di Playwright oppure il browser specificato da `CHROMIUM_PATH`. Per la build di verifica in ambiente Linux è stato usato il fallback WASM di SWC 1.16.12 al posto del binding nativo, con Xvfb per i test Electron.

```bash
GUITARSET_DIR=/dati/GuitarSet GUITARSET_LIMIT=12 npm run benchmark
GUITARSET_DIR=/dati/verifica npm run benchmark
ffmpeg -i resources/samples/romance.ogg -t 5 audio.wav
ffmpeg -ss 394 -i "$VIDEO" -t 5 -preset ultrafast -crf 15 -c:a pcm_s16le tab.mkv
ffmpeg -i tab.mkv -vf 'crop=260:142:1008:124,scale=520:284' -c:a copy -preset ultrafast -crf 15 solo.mkv
for clip in audio.wav tab.mkv solo.mkv
do
  npm run measure -- "$clip"
  npm run measure -- "$clip" --isolate guitar --model "$TABELLO_DEMUCS_MODEL"
done
for clip in tab solo
do
  ffmpeg -i "$clip.mkv" -an -c:v copy "$clip.mp4"
  npm run measure:vision -- "$clip.mp4" guitar
done
npm run typecheck
npm run lint
npm test
npm run build
npm run test:e2e
```

Per le prove originali un programma esterno ha cronometrato le funzioni esistenti senza modificare la revisione iniziale. Il nuovo comando audio riproduce le fasi separatamente dalla visione, senza caricare le finestre della mano. Per consentire diagnosi complete prosegue anche su audio rifiutato, riportando `passesMusicCheck`. La versione desktop interrompe il lavoro appena lo può fare. I risultati numerici non sono garanzie di latenza sul computer dell'utente.

Basic Pitch, MediaPipe, sintesi e grafica lavorano in locale. Per Demucs usare l'importazione locale o il download iniziale previsto dall'app. I pesi di HTDemucs restano esterni per i termini di licenza, con verifica SHA-256 secondo `src/main/separation/model.ts`. Il controllo aggiornamenti dell'app è separato dall'inferenza. Nessun servizio remoto partecipa alla trascrizione.
