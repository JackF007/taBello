# TaBello · Tecnologie e scelta del motore

Confronto con `main` alla revisione `798a2d7`. Le versioni sono quelle bloccate in `package-lock.json`. Le elaborazioni musicali e video avvengono sul dispositivo.

| Fase | Tecnologia | Cosa è cambiato |
|---|---|---|
| Desktop e interfaccia | Electron 44.9.3, React 18.3.1, TypeScript 5.6.3, Radix UI e Tailwind CSS | Stessa base. Nuovi controlli per studio, confronto delle versioni e timbro. L'aggiornamento separato di Dependabot porta Vite da 7.3.7 a 7.3.8. |
| Ingresso | FFmpeg, tramite ffmpeg-static 5.3.0 | Decodifica e gestione dei buffer stereo per l'isolamento. |
| Separazione facoltativa | HTDemucs 6s, ONNX Runtime Web 1.23.2 su WebAssembly | Pesi invariati. Elaborazione per finestre e riduzione delle copie in memoria. Compatibilità con il vecchio modello a quattro parti. |
| Note e attacchi | Spotify Basic Pitch 1.0.1, TensorFlow.js 4.22.0 su WebAssembly | Resta il motore predefinito. Il post-processing riusa i calcoli sui picchi. |
| Secondo parere per chitarra | TabCNN GuitarProFX, trasformata a Q costante e ONNX Runtime | Nuovo modello locale opzionale incluso. Stima le corde e i tasti da 0 a 19. Il risultato si combina con Basic Pitch solo con sufficiente accordo. |
| Video | MediaPipe Tasks Vision 1.2.0 per la mano, lettore ottico di tab in TypeScript | Miglioramenti per contrasto, tab scure, cifre piccole e sincronizzazione. La lettura delle cifre è algoritmica. |
| Spartito e suono | alphaTab 1.8.4, GeneralUser GS, Web Audio | Nuovi controlli sul segnale sintetizzato, ripetizioni A–B e incremento progressivo del tempo. |
| Strumento interattivo | Three.js 0.180.0 su WebGL 2 | Nuovi modelli geometrici di chitarra, basso e ukulele, camera orbitale, filo di ferro, anteprima e modifica dei tasti. |

## Quale modalità scegliere

- **Chitarra sola, sei corde EADGBE senza capotasto**. Prova Guitar+ se conta la diteggiatura. Il modello richiede più tempo e memoria. In *Versions* puoi confrontare Basic Pitch quando le due letture sono state combinate.
- **Video con tablatura leggibile**. Parti da Basic Pitch e lascia attivo il controllo video. Le posizioni vengono dalla tab quando l'audio la conferma. La seconda rete non è sempre vantaggiosa per il ritmo.
- **Basso, ukulele, capotasto o altre accordature**. Usa Basic Pitch. La stima di corda di Guitar+ è specifica della chitarra standard.
- **Gruppo con più strumenti**. Prova *Isolate* se le altre parti disturbano. I pesi HTDemucs 6s richiedono un'importazione locale o un download iniziale di circa 110 MB e sono soggetti alla licenza del modello. Il programma verifica il file prima di usarlo.

## Suonare con un timbro simile alla registrazione

Apri **Transcription → Tone**. **Match tone** usa il rapporto fra energia sopra e sotto 1 kHz, stimato in un massimo di 48 finestre da 85 ms dopo gli attacchi. Servono almeno tre finestre utili. Nei progetti precedenti è disponibile la regolazione manuale. Per ottenere il profilo occorre effettuare una nuova trascrizione.

Il player misura il proprio suono e avvicina la brillantezza al valore mediano della registrazione con una correzione limitata a ±9 dB. **Treble** aggiunge una regolazione manuale e **Drive** introduce saturazione. **Reset tone** torna al suono iniziale. Il trattamento riguarda l'uscita sintetizzata, incluso il click se attivo. *Original*, *Track*, i file esportati e il controllo *Preview tone* del tasto 3D restano indipendenti.

La stima usa la parte isolata se disponibile. Nel mix anche piatti e voce influiscono sulla misura. Il progetto memorizza il rapporto e il numero di finestre. Le regolazioni del player durano per la sessione dello spartito. Il profilo approssima la brillantezza e non identifica pickup, amplificatori, pedali o riverbero.

## Verifica delle pennate nella tab video

Nelle battute dense di accordi il lettore prova una griglia di semicrome. Considera che la spaziatura grafica comprime i valori lunghi e che una sincope legata a cavallo del movimento può occupare due spazi. La griglia deve spiegare l'intera battuta e trovare conferma audio per almeno il 40% delle colonne, escludendo dal conteggio delle conferme il primo attacco. In caso contrario resta l'allineamento libero. La dinamica e le tecniche rilevate nell'audio seguono la singola altezza nell'accordo. Un'ottava di differenza può aiutare il ritmo, ma non trasferisce una tecnica. Gli unisoni ambigui e le corde a vuoto non ricevono bend.

Confronto con `e5de741` sulla lezione privata di 157,4 s, riutilizzando le medesime 39 battute lette nel renderer e le medesime uscite audio. Le 928 note dalla tab vengono confrontate con 936 posizioni nella guida manuale. Per ogni posizione in ordine cronologico si prende la prima nota ancora libera sulla stessa corda, con lo stesso tasto ed entro la tolleranza indicata. Il punteggio F1 è due volte il numero delle corrispondenze diviso per la somma delle due numerosità.

| Riferimento audio | Tolleranza | Corrispondenze prima → dopo | F1 prima → dopo |
|---|---:|---:|---:|
| Basic Pitch | 50 ms | 535 → 734 | 57,40% → 78,76% |
| Basic Pitch | 100 ms | 648 → 793 | 69,53% → 85,09% |
| Guitar+ | 50 ms | 524 → 710 | 56,22% → 76,18% |
| Guitar+ | 100 ms | 641 → 775 | 68,78% → 83,15% |

La guida ritmica deriva dalla lettura della tab e da inizi di battuta stimati anche con TaBello. È una verifica sul brano usato per lo sviluppo, con tempi nominali. Non misura in modo indipendente il gesto del chitarrista. La prova non valuta durate, tecniche, swing o altre impaginazioni. I dati privati restano fuori dal repository.

Per il confronto su 36 registrazioni annotate, i tempi di Guitar+ e i riferimenti visivi vedi [Guitar+](guitar-plus-it.md). Per le misure iniziali sui tre profili vedi [Audit](audit-it.md).
