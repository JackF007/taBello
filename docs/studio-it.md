# Studiare un brano con TaBello

## Chitarra sola o duetto

Per una cover con tab sovraimpressa scegli **Guitar → Violin part → Guitar only**. La trascrizione conserva tutte le note per la chitarra. Con **Auto** la seconda parte compare solo se emergono più frasi compatibili con un arco. Se conosci già l’organico e manca un breve intervento, riprova con **Guitar + violin**. Questa modalità accetta meno indizi e può includere note di chitarra.

Per un duetto acustico parti con **Isolate** spento. Demucs non dispone di una traccia dedicata al violino. Apri **Violin (estimated)** e premi **Play** per ascoltare le note stimate con il timbro del violino. Lo spartito parte dalla battuta del primo ingresso. **Original** riproduce il mix. **Write as guitar tab** adatta il registro e il timbro alla chitarra. Per studiare la parte del violino sulla chitarra è utile confrontare le due versioni.

Nei progetti precedenti il nuovo banco sonoro funziona alla riapertura. Il contenuto delle tracce salvate resta invariato. Se il violino era un falso positivo, **Copy notes to main tab** recupera gli attacchi mancanti nella bozza principale. La copia si può annullare, lascia disponibile la parte separata e conserva le modifiche a durata e corda degli attacchi già presenti alla stessa altezza e allo stesso istante. Per ricalcolare la divisione importa di nuovo il file.

## Esercizi e controlli

| Obiettivo | Comandi da provare | Verifica e limiti |
|---|---|---|
| Riprendere un brano | **Continue practicing** | Apre il progetto modificato più di recente. Non ripristina la posizione del cursore. |
| Trascrivere un arpeggio | Strumento, sensibilità, file o esempio | I test controllano caricamento, annullamento, file illeggibili e assenza di musica. Sensitive può aggiungere rumore. |
| Confrontare due letture della chitarra | **Guitar+**, **Versions → Basic Pitch** | Verifica sul campione locale con TabCNN. Preferire sei corde, accordatura standard e nessun capo. |
| Capire se un passaggio viene dal basso | **Isolate**, tracce e scelta strumento | Il modello opzionale richiede un primo download. Il test di separazione reale richiede i pesi Demucs. |
| Verificare una posizione contro il video | Lettura della tab sovraimpressa, **Hand from the video** | I test coprono riconoscimento e allineamento su casi controllati. Se il video mostra la mano destra o il violino, controlla il confronto prima di fidarti. |
| Studiare un cambio di accordo | **Neck**, **Follow**, **Next**, attacco precedente e successivo | I test verificano il raggruppamento degli attacchi e la finestra dei tasti. Il numero sul segnaposto è relativo al capo. |
| Osservare una piegatura | **3D → Follow**, poi rallenta | Le corde seguono il bend e il rilascio scritti. Test matematici su capo, tasto, ponte e curva. L’oscillazione visiva è rallentata per lo schermo. |
| Provare una diteggiatura | **3D → Hands**, **Flip**, **Full** | Modelli articolati locali. La posa è suggerita dalla tab. Diteggiature alternative, barrè, salti estesi e pennata reale restano approssimativi. |
| Provare un tasto o cambiare il suono | Click sul manico, **Preview tone**, **Tone**, **Match tone**, **Treble**, **Drive** | La prova del tasto è separata dal player. Il confronto timbrico stima la brillantezza. L’audio originale resta invariato. |
| Sentire una parte secondaria | Play sul pentagramma, poi **Write as guitar tab** | Rendering PCM offline per violino, pianoforte, coro e archi. Il test controlla programma MIDI, altezza della nota e segnale in uscita. |
| Costruire velocità | Loop di battuta o **A/B**, **Build speed**, metronomo e conteggio | Il test del player verifica il passaggio dal 60% al 65%. Il conteggio iniziale usa la sintesi. |
| Seguire un rubato | Tempo automatico, costante o del musicista e **Original** | Verifiche sulla griglia temporale e sul cambio di sorgente. Controlla gli attacchi dopo lunghe pause. |
| Adattare un pezzo alla voce | Tonalità, trasposizione, capo, accordatura, melodia o basso | Il brano originale resta alla sua altezza. La trasposizione si ascolta in sintesi. |
| Correggere una battuta | Selezione, trascinamento, corda alternativa, valore, elimina, annulla e ripristina | Test di modifica e salvataggio della bozza. Salva una versione prima di confrontare due arrangiamenti. |
| Portare lo studio alle prove | Libreria, versioni, PDF, MIDI, Guitar Pro, alphaTex | Controlli su esportazione e formati. Verificare l’impaginazione nel programma di destinazione. |

## Riscontro sulle registrazioni

Confronto rispetto a `e89a546`, con le stesse note di Basic Pitch prima della divisione, sensibilità normale, chitarra, senza isolamento, TabCNN o sostituzione con la tab del video. La misura riguarda l’assegnazione delle note. Per il duetto è stata usata la traccia mono a 24 kHz disponibile dall’allegato, ricampionata a 22.050 Hz. I conteggi possono quindi differire da quelli di un progetto creato dal file originale.

| Registrazione | Note in ingresso | Al violino prima | Al violino in Auto | Alla chitarra in Auto |
|---|---:|---:|---:|---:|
| Purple Rain, 157 s | 504 | 38 | 0 | 504 |
| Café 1930, 512 s | 1.827 | 154 | 337 | 1.490 |

Nel duetto il primo attacco stimato del violino passa da 3,1 a 60,48 secondi. Il confronto è utile per scoprire attribuzioni impossibili nell’introduzione. Non misura precisione o richiamo sul resto del brano. Mancano annotazioni indipendenti delle singole note. Un assolo elettrico molto sostenuto può ancora ingannare Auto, mentre pizzicati e interventi brevi possono restare nella chitarra.

Il motore mantiene Basic Pitch, TabCNN opzionale, Demucs e MediaPipe. La nuova regola locale confronta attacchi, registro, tenuta e armoniche su gruppi di note. Il player usa alphaTab e GeneralUser GS. Three.js carica i modelli WebXR delle mani solo su richiesta.

Con gli stessi eventi di Basic Pitch, in modalità **Guitar + violin** il duetto ha prodotto 381 note stimate e la cover nessuna. Per controllare le regressioni su altre chitarre sono state riutilizzate le attivazioni di 36 registrazioni GuitarSet (4.449 eventi) e di quattro esempi locali (247 eventi). Nessuna traccia di violino generata in Auto, sia prima sia dopo.

Per ripetere la verifica su un file locale usa `npm run measure -- "brano.mp4" --violin auto --range 0-45 --range 45-100`. I campi `firstViolinSeconds` e `timingsMs.violin` riportano il primo ingresso e il tempo del rilevatore. Confronta con `--violin off` e `--violin duet`.

## Verifiche della revisione

Sulla build Linux di Electron sono passati tutti i 15 scenari Playwright di `e2e/app.spec.ts`. Quattordici sono stati eseguiti senza pesi Demucs preinstallati, il quindicesimo separatamente con `htdemucs_6s.onnx`. Il secondo avvio verifica il basso isolato, l’accordatura, la trascrizione di un’altra parte e il ritorno alla principale. La prova del progetto precedente verifica anche l’ascolto, il passaggio a tab e il recupero delle note nella bozza.

La suite Vitest ha superato 323 prove con due casi opzionali esclusi. Entrambi sono poi passati con i pesi Demucs locali. Sul campione di gruppo incluso il test richiede un guadagno di precisione sulle note del basso superiore a 20 punti percentuali e F1 superiore a 0,80. Queste soglie riguardano il basso del campione. Il test aggiuntivo sulle corde ha verificato l’arresto dell’animazione, le legature e la posizione del bend in pausa. Anche build, controllo dei tipi e lint sono passati.

Per ripetere le verifiche esegui `npm run typecheck`, `npm run lint`, `npm test` e `npm run test:e2e`. Imposta la variabile d’ambiente `TABELLO_DEMUCS_MODEL` sul percorso locale dei pesi per le prove di isolamento. Per ripetere il solo scenario Electron con il modello usa `npm run test:e2e -- -g "isolates the bass of the band sample"`. Le prove non certificano la resa su ogni scheda grafica, la naturalezza di ogni presa o la precisione della trascrizione su brani diversi.
