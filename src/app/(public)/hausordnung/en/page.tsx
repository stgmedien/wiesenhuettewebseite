import { Address, Block, LangSwitch } from "../parts";

export const metadata = {
  title: "House rules · Wiesenhütte",
  description:
    "House rules of the Wiesenhütte: before arrival, during your stay, check-out checklist. Binding for all guests.",
};

/** Übersetzung der Hausordnung, Fassung 2026-10. Verbindlich ist die deutsche Seite. */
export default function HouseRulesEnPage() {
  return (
    <div lang="en" className="bg-[var(--color-wh-snow)] px-6 sm:px-8 py-16 sm:py-24">
      <div className="max-w-[820px] mx-auto">
        <LangSwitch current="en" />
        <div className="eyebrow">Wiesenhütte</div>
        <h1 className="text-[44px] sm:text-[56px] mt-4 mb-2">House rules</h1>
        <p className="text-base sm:text-[18px] leading-relaxed text-[var(--color-wh-fg-muted)] mt-4">
          Binding for all guests and part of the rental agreement. This is a translation for your
          convenience; the German version is the legally binding one.
        </p>
        <p className="leading-relaxed mt-6">
          The Wiesenhütte is a self-catering hut for club, school and group trips. It is simple and
          close to nature on purpose, and it is run by the club Skifreunde Gütersloh e.V.
        </p>
        <p className="leading-relaxed">
          We welcome every group that fits in here. What does not fit: events or party stays.
          Excessive drinking, loud parties or behaviour that disturbs the neighbours or damages the
          hut can lead to you being asked to leave and to the deposit being withheld.
        </p>

        <Block title="Before you arrive">
          <ul>
            <li>
              <strong>Guest card (Kurkarte):</strong> At the latest 14 days before arrival, please
              fill in the digital registration form (we send you the link by email). This is
              required by law (registration duty and tourist tax of the town of Winterberg). Please
              enter every person travelling individually, children too. The tourist tax only
              applies from age 16. We then send you the guest cards as a PDF, together with the
              fire brigade list. Please print both and bring them with you. No printer? Just let us
              know and Toni Klauke will print the guest cards for you.
            </li>
            <li>
              <strong>Bed linen:</strong> Only a pillow is provided. Please bring a fitted sheet, a
              pillowcase and a sleeping bag or a duvet with cover. The grey covers on the mattresses
              are mattress protectors and do not replace your own fitted sheet.
            </li>
            <li>
              <strong>Arrival:</strong> There is no fixed arrival time. Please call our hut warden
              Toni Klauke at least 2 days in advance to agree on your arrival time. He is best
              reached daily between 3 and 9 pm, text messages are welcome too and Toni will call
              you back. The hut is cleaned the day before at the latest, and Toni is happy to fit
              in with your plans. He welcomes you in person and hands over the keys.
            </li>
          </ul>
          <Address lang="en" />
          <ul>
            <li>
              <strong>Fire brigade list:</strong> Please fill in the list we sent you and hang it on
              the clipboard behind the first entrance door, top left. On arrival, cross out anyone
              who did not come, so that in an emergency the fire brigade does not wait for someone
              who is not there. Please do the same if someone leaves early.
            </li>
            <li>
              <strong>Defects:</strong> If you notice anything right after arrival, please tell the
              hut warden briefly so that we can record it.
            </li>
          </ul>
        </Block>

        <Block title="During your stay">
          <div className="rounded-[var(--radius-md)] border-l-4 border-[var(--color-wh-sunset)] bg-[var(--color-wh-beige)] px-4 py-3">
            <p className="m-0">
              <strong>Quiet &amp; consideration:</strong> The hut is on the edge of the village with
              neighbours all around. From 10 pm, quiet hours apply, especially outdoors and on the
              terrace. No loud parties, please, and keep conversations and music at room volume
              after 10 pm.
            </p>
          </div>
          <ul>
            <li>
              <strong>Smoking:</strong> The house is completely non-smoking. For outside, there are
              ashtrays in the form of jars with lids in the storeroom. An entrance without cigarette
              butts simply looks nicer.
            </li>
            <li>
              <strong>Pets:</strong> Out of consideration for people with allergies, pets are
              unfortunately not allowed.
            </li>
            <li>
              <strong>Shoes:</strong> Indoors, please wear slippers only. With ski boots, use the
              basement entrance only.
            </li>
            <li>
              <strong>Furniture:</strong> The wooden chairs from the house stay inside. For outside
              there are plenty of chairs and tables in the basement.
            </li>
            <li>
              <strong>Open fire:</strong> Open fire is currently not permitted on the grounds. This
              also applies to the existing fire pit and to fire bowls or fire baskets you bring
              along.
            </li>
            <li>
              <strong>Kitchen:</strong> Please use the oven with baking paper only.
            </li>
            <li>
              <strong>What the hut provides:</strong> Washing-up liquid, dishwasher tabs, dishcloths,
              hand soap at the sinks and, on arrival, one roll of toilet paper per toilet. Please
              bring further toilet paper and toiletries yourselves.
            </li>
            <li>
              <strong>Tea towels:</strong> You are welcome to use the tea towels. Please hang them up
              to dry in the kitchen after use.
            </li>
            <li>
              <strong>Bedrooms:</strong> For hygiene reasons, please do not take food, sweets or
              drinks other than water into the bedrooms, and take your rubbish back out. For safety
              reasons, please do not charge phones there either.
            </li>
            <li>
              <strong>Rubbish:</strong> Please separate it properly. Winterberg checks this strictly.
            </li>
            <li>
              <strong>Saving energy:</strong> Close the thick curtains between the floors to avoid
              draughts throughout the house. Close outside doors quickly, especially when it is
              cold. There is no need to overheat the bedrooms: with warmer clothes or a thicker
              sleeping bag it stays cosy and saves energy.
            </li>
          </ul>
        </Block>

        <Block title="Checklist for arrival &amp; departure">
          <p className="font-semibold mb-1">On arrival</p>
          <ul className="space-y-1.5">
            <li>Make the beds</li>
            <li>Hang up the completed fire brigade list (see above)</li>
          </ul>

          <p className="font-semibold mt-6 mb-1">On departure</p>
          <p>
            If anything got broken during your stay, please tell the hut warden before handing over
            the keys. We will record the damage together and invoice it. If there is significant
            extra work (cleaning, tidying up, rubbish left behind), we reserve the right to withhold
            a corresponding part of the deposit.
          </p>
          <p className="mt-4 mb-1">This is how we would love you to leave the hut:</p>
          <ul className="space-y-1.5">
            <li>Swept clean, with the furniture back in its original place</li>
            <li>Please do not put the chairs up on the tables</li>
            <li>All windows closed</li>
            <li>
              All radiators set correctly: mid-November to mid-March on level 1, otherwise on frost
              protection (✻)
            </li>
            <li>
              Dishwasher finished and emptied (including the cutlery drawer), dishes put away. If
              you are short of time, please wash the last items by hand. When you leave the hut, the
              power is switched off: a machine still running stops in the middle of its programme,
              and the cleaning team has to stay longer to run it again and empty it. For this we
              reserve a flat fee of €50 from the deposit. Tip: for the breakfast dishes on the last
              day, the gentle programme with turbo is enough and is quicker.
            </li>
            <li>Oven wiped out</li>
            <li>Fridges empty and switched off, doors left open (against mould and smells)</li>
            <li>Tea towels hung up to dry in the kitchen</li>
            <li>Chairs and tables from outside back in the basement</li>
            <li>Barbecue cleaned</li>
            <li>Ashtray jars cleaned and back in the storeroom</li>
            <li>
              General waste into the black bins at the car park above, paper/cardboard broken down
              into the blue bin (so there is room for the next group), yellow bags under the carport
              at the neighbour&apos;s, Bundesstraße 10
            </li>
            <li>Please take all leftover food, drinks, empty bottles and any other rubbish with you</li>
            <li>
              <strong>Leave the hut by 12 noon.</strong>
            </li>
            <li>
              Hand the keys to Toni Klauke as agreed or put them in his letterbox. Address: Vorm
              Rohrbach 1 (just around the corner).
            </li>
          </ul>
          <p className="font-bold mt-4">
            The hut is checked for the refund of the deposit by the hut warden at key handover and
            finally by the cleaning team.
          </p>
        </Block>

        <p className="mt-12 text-center text-[var(--color-wh-fg-muted)] italic">
          Skifreunde Gütersloh e.V. wish you a really lovely stay!
        </p>
      </div>
    </div>
  );
}
