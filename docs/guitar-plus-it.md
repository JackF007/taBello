# Guitar+ e lettura delle tab a bassa risoluzione

Questa seconda fase parte da `ad4da3f`. Per la baseline iniziale, i tre profili con e senza isolamento, la scansione della mano e i limiti dell'audit vedi [l'audit tecnico](audit-it.md).

## Scelta del motore

**Chitarra a sei corde in EADGBE senza capotasto.** Su *Transcribe* puoi selezionare **Guitar+ · TabCNN**. È una seconda analisi locale. Il modello GuitarProFX stima per ciascuna corda se tace o quale tasto fra 0 e 19 è suonato. Il trasformatore a Q costante e l'inferenza ONNX girano nel processo di trascrizione. I pesi di circa 3,2 MiB sono inclusi [con licenza e provenienza](../resources/tabcnn/ATTRIBUTION.md).

**Altre accordature, capotasto, basso, ukulele o computer con poca memoria.** Lascia Guitar+ disattivato. Per gli strumenti diversi dalla chitarra il comando è nascosto. Per separare uno strumento da un gruppo resta disponibile l'opzione indipendente *Isolate*.

**Video con tab leggibile.** La priorità resta alla tab verificata con l'audio. In *Versions* puoi confrontare le note della lettura video (*Detected*) con quelle audio (*Audio only* oppure *Guitar+*). Quando i modelli sono stati combinati trovi anche *Basic Pitch*. Per un audio senza tab, *Detected* è direttamente il risultato dell'analisi scelta. Le versioni riguardano le note. Il progetto mantiene le impostazioni comuni di tempo e accordatura.

La combinazione richiede almeno tre conferme e almeno il 65% delle note di partenza riconosciute da entrambi. Altrimenti si conserva la trascrizione di base. La modalità bilanciata recupera attacchi deboli dalle attivazioni già calcolate e ammette proposte aggiuntive solo in presenza di un attacco acustico. Esclude una nuova nota se coincide con la salita di un bend o una corda già impegnata. I suggerimenti di corda sono preferenze dell'arrangiatore, subordinate a correzioni manuali e indicazioni della mano. Le diteggiature stimate perdono effetto con altre accordature e capotasto.

## Risultati sui brani annotati

36 registrazioni microfoniche di GuitarSet, 5.518 note di riferimento, sensibilità bilanciata. Confronto della decodifica prima della separazione degli archi, come in `benchmark/guitarset/run.ts`. Stessa altezza MIDI e attacco entro 50 ms, abbinamento uno a uno. La media attribuisce lo stesso peso a ciascuna registrazione.

| Metrica | Basic Pitch con TaBello | Guitar+ |
|---|---:|---:|
| Precisione delle note | 85,85% | 89,95% |
| Richiamo | 76,70% | 79,30% |
| F1 delle note | 80,08% | 83,63% |
| F1 con fine nota | 53,44% | 58,34% |
| Corda corretta fra le note abbinate e collocate | 55,11% | 98,93% |
| Media degli errori ritmici mediani | 26,73 ms | 26,85 ms |

Il punteggio F1 migliora su 34 registrazioni, resta invariato su una e cala di 0,53 punti su un assolo. Su due registrazioni scende la precisione delle note. La sola uscita di TabCNN perdeva molti attacchi, con F1 del 68,41% nel gruppo B e del 75,42% nel C. Ho quindi mantenuto Basic Pitch per gli attacchi. **Questi risultati stimano il comportamento su questo campione.** Il modello può aver visto GuitarSet in addestramento. Mancano una validazione indipendente su altri chitarristi e una verifica separata della distorsione. Anche la metrica delle corde è condizionata alla corretta identificazione e collocazione della nota.

| Gruppo di 12 tracce | F1 base | F1 Guitar+ |
|---|---:|---:|
| A · esecutore 00, bossa nova | 80,82% | 85,19% |
| B · esecutore 00, altri generi | 76,19% | 80,33% |
| C · esecutore 01, bossa nova | 83,22% | 85,35% |

[Dettaglio per registrazione](measurements/guitar-plus.json). Le due reti sono state eseguite sui 36 file. Le varianti della decodifica sono state confrontate riutilizzando le uscite salvate localmente. Il gruppo A è stato anche rieseguito con il comando di benchmark integrato. Per i quattro esempi sintetici di TaBello, l'F1 degli attacchi suonati è identico fra le due modalità dopo aver escluso gli attacchi spuri sui bend. Le corde dei suoni sintetici non hanno etichette affidabili. Le tecniche della frase blues richiedono ancora una verifica a orecchio.

## Tempi e memoria

Stessa macchina Linux a 2 vCPU e 8 GiB dell'audit. Su 45 secondi di Romance, senza Demucs, la mediana su tre esecuzioni alternate del post-processing scende da 286 a 168 ms. Le due durate minime condividono la ricerca dei picchi. Le note del percorso di base coincidono con quelle precedenti sulle 36 registrazioni. La fase dominante rimane l'inferenza.

| Prova singola su 45 s | Tempo totale | CPU | Picco RSS |
|---|---:|---:|---:|
| Base ottimizzata | 5,48 s | 5,99 s | 473 MiB |
| Guitar+ | 10,55 s | 15,86 s | 719 MiB |

I [tempi grezzi](measurements/runtime-plus.json) includono anche una variante di HTDemucs 6s scartata. Su 7 s sintetici, saltare l'ultima finestra ha portato il tempo da 21,87 a 11,69 s ma la correlazione del basso nell'ultimo secondo è scesa da 0,99146 a 0,99129. L'app conserva la sovrapposizione originaria. I pesi Demucs restano un download facoltativo soggetto alla loro licenza.

## Prova video a 360p

Su una lezione privata di 157,4 s, la distanza fra le linee è di soli 9 pixel. Prima di separare le corde, il lettore ora individua nella parte più scura dell'inchiostro le pause e i simboli di misura alti. Protegge il confine fra battute adiacenti che ripetono lo stesso accordo in 4/4 e 2/4. Un attacco vicino al primo battito può confermare un accordo spostato dalla firma di tempo. Note e click ricavati dalla tab si fermano al taglio del video.

Confronto locale su 315 fotogrammi fissi a 2 fps, ritaglio della fascia inferiore di 112 pixel. La guida di controllo manuale contiene 936 posizioni numeriche fra le battute 2 e 40. Per ogni battuta si allineano le colonne in ordine, massimizzando le coppie corda e tasto esatte. Sono esclusi colpi stoppati e prosecuzioni legate. Si passa da 904 corrispondenze su 925 posizioni lette a 918 su 933, F1 da 97,15% a 98,23%. Questo controllo riguarda la lettura delle posizioni. Il ritmo, le durate e le tecniche richiedono verifiche distinte. La guida è stata preparata osservando sia i fotogrammi sia l'uscita del lettore.

La scansione nel renderer, soggetta alla temporizzazione di Chromium, ha seguito 39 battute suonate a circa 58 BPM, con 915 corrispondenze su 931 posizioni. Ha letto la tab in 306 dei 315 fotogrammi. La mano ha fornito solo 8 finestre utilizzabili. Senza isolamento, Basic Pitch conferma il 33,8% degli attacchi della tab e Guitar+ il 31,1%, ammettendo un'ottava e 400 ms. Questa percentuale è il controllo incrociato per scegliere la sorgente. Il filmato, le note e la guida privata restano fuori dal repository.

## Comandi di verifica

Usare le coppie di file JAMS e WAV indicate nel JSON, in cartelle separate per ciascun gruppo come [nell'audit](audit-it.md). I dati GuitarSet di Xi et al. (2018) sono disponibili [con licenza CC BY 4.0](https://doi.org/10.5281/zenodo.3371780).

```sh
GUITARSET_DIR=/dati/gruppoA npm run benchmark
GUITARSET_DIR=/dati/gruppoA GUITARSET_TABCNN=1 npm run benchmark
npm run measure:guitar
npm run measure -- registrazione.wav
npm run measure -- registrazione.wav --tabcnn
CHROMIUM_PATH=/usr/bin/chromium npm run measure:vision -- lezione.mp4 guitar
```

## Due riferimenti per la modalità studio

Ritagli ricavati dal video di riferimento fornito, *AI just broke guitar (1).mp4*, intorno a 0:32 e 3:28. Sono riferimenti visivi per la progettazione. Le immagini non sono incluse nel pacchetto desktop e i diritti restano ai rispettivi titolari.

![Barra della lezione, selezione del modello, vista e comandi di tono](references/lesson-controls.png)

![Descrizione della camera 3D e della riproduzione sincronizzata](references/lesson-brief.png)

Nella vista 3D si può trascinare la camera, usare *Wireframe*, ripristinare la vista, toccare un tasto e regolare *Preview tone* a riproduzione ferma. Se è selezionata una nota dello spartito, *Replace selected note* applica la nuova posizione. Il comando evita modifiche accidentali durante la rotazione. Il timbro dell'anteprima è una sintesi locale semplice. La ricostruzione automatica del suono dell'amplificatore e la leva del vibrato restano da realizzare.
