import { Address, Block, LangSwitch } from "../parts";

export const metadata = {
  title: "Huisregels · Wiesenhütte",
  description:
    "Huisregels van de Wiesenhütte: voor aankomst, tijdens het verblijf, checklist voor vertrek. Bindend voor alle gasten.",
};

/** Übersetzung der Hausordnung, Fassung 2026-10. Verbindlich ist die deutsche Seite. */
export default function HuisregelsNlPage() {
  return (
    <div lang="nl" className="bg-[var(--color-wh-snow)] px-6 sm:px-8 py-16 sm:py-24">
      <div className="max-w-[820px] mx-auto">
        <LangSwitch current="nl" />
        <div className="eyebrow">Wiesenhütte</div>
        <h1 className="text-[44px] sm:text-[56px] mt-4 mb-2">Huisregels</h1>
        <p className="text-base sm:text-[18px] leading-relaxed text-[var(--color-wh-fg-muted)] mt-4">
          Bindend voor alle gasten en onderdeel van de huurovereenkomst. Dit is een vertaling voor
          jullie gemak; juridisch bindend is de Duitse versie.
        </p>
        <p className="leading-relaxed mt-6">
          De Wiesenhütte is een zelfkookhut voor verenigings-, school- en groepsreizen. Bewust
          eenvoudig en dicht bij de natuur, en gedragen door de vereniging Skifreunde Gütersloh e.V.
        </p>
        <p className="leading-relaxed">
          Elke groep die bij ons past is van harte welkom. Wat niet bij ons past: evenementen of
          puur feestverblijf. Overmatig alcoholgebruik, luide feesten of gedrag dat de buren stoort
          of de hut beschadigt, kan ertoe leiden dat jullie moeten vertrekken en dat de borg wordt
          ingehouden.
        </p>

        <Block title="Voor aankomst">
          <ul>
            <li>
              <strong>Gastenkaart (Kurkarte):</strong> Vul uiterlijk 14 dagen voor aankomst het
              digitale meldformulier in (de link sturen wij jullie per e-mail). Dat is wettelijk
              verplicht (meldplicht en toeristenbelasting van de stad Winterberg). Vul alle
              reizigers afzonderlijk in, ook kinderen. De toeristenbelasting geldt pas vanaf 16
              jaar. Daarna sturen wij jullie de gastenkaarten als pdf, samen met de lijst voor de
              brandweer. Druk beide af en neem ze mee bij aankomst. Geen printer? Laat het ons
              gewoon weten, dan drukt Toni Klauke de gastenkaarten voor jullie af.
            </li>
            <li>
              <strong>Beddengoed:</strong> Alleen een hoofdkussen is aanwezig. Neem zelf een
              hoeslaken, een kussensloop en een slaapzak of dekbed met overtrek mee. De grijze hoezen
              op de matrassen zijn matrasbeschermers en vervangen geen eigen hoeslaken.
            </li>
            <li>
              <strong>Aankomst:</strong> Er is geen vaste aankomsttijd. Bel uiterlijk 2 dagen van
              tevoren met onze hutbeheerder Toni Klauke om de aankomsttijd af te spreken. Hij is het
              best bereikbaar dagelijks tussen 15 en 21 uur, een sms mag ook en Toni belt terug. De
              hut is uiterlijk de dag ervoor schoongemaakt en Toni past zich graag aan jullie aan.
              Hij ontvangt jullie persoonlijk en geeft de sleutels af.
            </li>
          </ul>
          <Address lang="nl" />
          <ul>
            <li>
              <strong>Brandweerlijst:</strong> Hang de ingevulde lijst die wij jullie sturen aan het
              klembord achter de eerste ingangsdeur, linksboven. Streep bij aankomst iedereen door
              die toch niet is meegekomen, zodat de brandweer bij nood niet wacht op iemand die er
              niet is. Doe dit ook als iemand eerder vertrekt.
            </li>
            <li>
              <strong>Gebreken:</strong> Valt jullie direct na aankomst iets op, meld het dan even
              bij de hutbeheerder, zodat wij het kunnen vastleggen.
            </li>
          </ul>
        </Block>

        <Block title="Tijdens het verblijf">
          <div className="rounded-[var(--radius-md)] border-l-4 border-[var(--color-wh-sunset)] bg-[var(--color-wh-beige)] px-4 py-3">
            <p className="m-0">
              <strong>Rust &amp; rekening houden met elkaar:</strong> De hut ligt aan de rand van het
              dorp met buren rondom. Vanaf 22:00 uur geldt een rusttijd, vooral buiten en op het
              terras. Geen luide feesten en houd gesprekken en muziek na 22 uur op kamervolume.
            </p>
          </div>
          <ul>
            <li>
              <strong>Roken:</strong> Het huis is volledig rookvrij. Voor buiten staan in de
              voorraadkamer asbakken klaar in de vorm van afsluitbare potten. Een ingang zonder
              peuken ziet er gewoon mooier uit.
            </li>
            <li>
              <strong>Huisdieren:</strong> Uit respect voor mensen met allergieën zijn huisdieren
              helaas niet toegestaan.
            </li>
            <li>
              <strong>Schoenen:</strong> Binnen alleen op pantoffels. Met skischoenen komen jullie
              uitsluitend via de kelderingang naar binnen.
            </li>
            <li>
              <strong>Meubels:</strong> De houten stoelen uit het huis blijven binnen. Voor buiten
              staan er genoeg stoelen en tafels in de kelder.
            </li>
            <li>
              <strong>Open vuur:</strong> Open vuur is op het terrein momenteel niet toegestaan. Dat
              geldt ook voor de bestaande vuurplaats en voor meegebrachte vuurschalen en vuurkorven.
            </li>
            <li>
              <strong>Keuken:</strong> Gebruik de oven alleen met bakpapier.
            </li>
            <li>
              <strong>Wat de hut verzorgt:</strong> Afwasmiddel, vaatwastabletten, vaatdoekjes,
              handzeep bij de wastafels en bij aankomst een rol toiletpapier per toilet. Neem extra
              toiletpapier en toiletartikelen zelf mee.
            </li>
            <li>
              <strong>Theedoeken:</strong> Jullie mogen de theedoeken gerust gebruiken. Hang ze na
              gebruik te drogen in de keuken.
            </li>
            <li>
              <strong>Slaapkamers:</strong> Neem om hygiënische redenen geen eten, snoep of drinken
              behalve water mee naar binnen en neem het afval weer mee naar buiten. Laad om
              veiligheidsredenen ook geen telefoons op in de slaapkamers.
            </li>
            <li>
              <strong>Afval:</strong> Scheid het afval goed. Winterberg controleert dat streng.
            </li>
            <li>
              <strong>Energie besparen:</strong> Doe de dikke gordijnen tussen de verdiepingen dicht,
              dat voorkomt tocht in het hele huis. Sluit buitendeuren snel weer, zeker als het koud
              is. De slaapkamers hoeven niet extra warm: met warmere kleding of een dikkere slaapzak
              blijft het gezellig en bespaar je energie.
            </li>
          </ul>
        </Block>

        <Block title="Checklist aankomst &amp; vertrek">
          <p className="font-semibold mb-1">Bij aankomst</p>
          <ul className="space-y-1.5">
            <li>Bedden opmaken</li>
            <li>Ingevulde brandweerlijst ophangen (zie boven)</li>
          </ul>

          <p className="font-semibold mt-6 mb-1">Bij vertrek</p>
          <p>
            Is er tijdens jullie verblijf iets kapotgegaan, meld het dan vóór de sleuteloverdracht
            bij de hutbeheerder. Schade leggen we dan samen vast en brengen we in rekening. Bij
            duidelijk extra werk (schoonmaken, opruimen, achtergelaten afval) behouden wij ons het
            recht voor een passend deel van de borg in te houden.
          </p>
          <p className="mt-4 mb-1">Zo laten jullie de hut het liefst achter:</p>
          <ul className="space-y-1.5">
            <li>Bezemschoon, met het meubilair terug op zijn oorspronkelijke plek</li>
            <li>Zet de stoelen niet op de tafels</li>
            <li>Alle ramen dicht</li>
            <li>
              Alle radiatoren goed ingesteld: half november tot half maart op stand 1, anders op
              vorstbeveiliging (✻)
            </li>
            <li>
              Vaatwasser klaar en uitgeruimd (inclusief bestekla), servies op zijn plek. Bij
              tijdgebrek de laatste dingen met de hand afwassen. Bij het verlaten van de hut wordt
              de stroom uitgeschakeld: een machine die nog draait, stopt dan midden in het programma
              en het schoonmaakteam moet langer blijven om hem opnieuw te laten draaien en uit te
              ruimen. Daarvoor houden wij €50 van de borg in. Tip: voor het ontbijtservies van de
              laatste dag is het fijnwasprogramma met turbo genoeg, dat gaat sneller.
            </li>
            <li>Oven uitgeveegd</li>
            <li>Koelkasten leeg en uitgeschakeld, deuren open laten (tegen schimmel en geurtjes)</li>
            <li>Theedoeken te drogen gehangen in de keuken</li>
            <li>Stoelen en tafels van buiten terug in de kelder</li>
            <li>Barbecue schoongemaakt</li>
            <li>Peukenpotten schoongemaakt en terug in de voorraadkamer</li>
            <li>
              Restafval in de zwarte containers bij de parkeerplaats boven, papier/karton klein
              gemaakt in de blauwe container (zodat er ook voor de volgende groep plek is), gele
              zakken onder de carport bij de buren, Bundesstraße 10
            </li>
            <li>Neem alle etensresten, drinken, leeg fust en ander afval mee</li>
            <li>
              <strong>De hut uiterlijk om 12:00 uur verlaten.</strong>
            </li>
            <li>
              Sleutels zoals afgesproken aan Toni Klauke geven of in zijn brievenbus doen. Adres:
              Vorm Rohrbach 1 (om de hoek).
            </li>
          </ul>
          <p className="font-bold mt-4">
            De controle van de hut voor de terugbetaling van de borg gebeurt door de hutbeheerder
            bij de sleuteloverdracht en tot slot door het schoonmaakteam.
          </p>
        </Block>

        <p className="mt-12 text-center text-[var(--color-wh-fg-muted)] italic">
          Skifreunde Gütersloh e.V. wenst jullie een heel fijn verblijf!
        </p>
      </div>
    </div>
  );
}
