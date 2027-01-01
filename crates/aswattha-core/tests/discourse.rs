//! W59 — the logical-flow engine test suite.
//!
//! Many phrasings per structure (not just the two examples in the brief) and
//! negative tests: plain narrative must stay Plain.

use aswattha_core::flow::{analyse, analyse_units, FlowKind, Role, StructureKind};
use aswattha_core::links::infer_kind;
use aswattha_core::model::BlockKind;

fn assert_structure(text: &str, want: StructureKind) {
    let got = analyse(text);
    assert_eq!(
        got.dominant(),
        want,
        "text: {text}\nstructures: {:?}\nroles: {:?}",
        got.structures,
        got.units.iter().map(|u| (u.role, u.cue.clone())).collect::<Vec<_>>()
    );
}

// --- causal chain ---------------------------------------------------------

#[test]
fn causal_chain_because_leads_to_therefore() {
    assert_structure(
        "Because the cache is cold, every request waits on the disk. That delay leads to a timeout. Therefore the client retries.",
        StructureKind::CausalChain,
    );
}

#[test]
fn causal_chain_leads_to_then_as_a_result() {
    assert_structure(
        "The factory uses cheap steel. This leads to corrosion. As a result the bridges fail early.",
        StructureKind::CausalChain,
    );
}

#[test]
fn causal_chain_since_and_consequently() {
    assert_structure(
        "Since the soil is dry, the crops wilt. This results in a poor harvest. Therefore the farmers lose money.",
        StructureKind::CausalChain,
    );
}

#[test]
fn causal_chain_causes_and_thus() {
    assert_structure(
        "Heat the water. The heat causes steam. Thus the turbine spins.",
        StructureKind::CausalChain,
    );
}

#[test]
fn causal_chain_in_one_sentence() {
    assert_structure(
        "Poor insulation leads to high bills, which in turn leads to debt.",
        StructureKind::CausalChain,
    );
}

#[test]
fn causal_chain_semicolon_causes_and_consequently() {
    assert_structure(
        "She trained every morning; this causes her stamina to rise. Consequently she wins races.",
        StructureKind::CausalChain,
    );
}

#[test]
fn causal_chain_virus_example() {
    assert_structure(
        "The virus spreads through droplets and leads to severe illness. Thus the clinic closes.",
        StructureKind::CausalChain,
    );
}

#[test]
fn causal_chain_gives_rise_to_and_consequently() {
    assert_structure(
        "Cutting the trees gives rise to flooding. Consequently the village loses its fields.",
        StructureKind::CausalChain,
    );
}

// --- two-sided argument ---------------------------------------------------

#[test]
fn two_sided_one_hand_other_hand_overall() {
    assert_structure(
        "On the one hand the plan is cheap. On the other hand it is slow to build. Overall it is worth it.",
        StructureKind::TwoSided,
    );
}

#[test]
fn two_sided_on_one_hand_on_the_other_hand_all_in_all() {
    assert_structure(
        "On one hand, remote work saves commuting time. On the other hand, it blurs the boundary between home and office. All in all, the trade is worth making.",
        StructureKind::TwoSided,
    );
}

#[test]
fn two_sided_for_one_thing_for_another_in_conclusion() {
    assert_structure(
        "For one thing the library is quiet. For another it is close to the station. In conclusion it is the best place to study.",
        StructureKind::TwoSided,
    );
}

#[test]
fn two_sided_without_closing_signpost() {
    assert_structure(
        "On the one hand, the drug lowers blood pressure. On the other hand, it causes fatigue.",
        StructureKind::TwoSided,
    );
}

#[test]
fn two_sided_first_option_other_hand_on_balance() {
    assert_structure(
        "The first option is cheaper. On the other hand, the second option is faster. On balance the second wins.",
        StructureKind::TwoSided,
    );
}

// --- premise -> conclusion ------------------------------------------------

#[test]
fn premise_conclusion_two_premises_therefore() {
    assert_structure(
        "The bridge has stood for a century. Engineers inspect it every year. Therefore it is safe.",
        StructureKind::PremiseConclusion,
    );
}

#[test]
fn premise_conclusion_because_then_hence() {
    assert_structure(
        "Because the data is incomplete, we cannot trust the average. Hence the report must be delayed.",
        StructureKind::PremiseConclusion,
    );
}

#[test]
fn premise_conclusion_since_and_thus() {
    assert_structure(
        "Every sample was stored at -80C. The protocol was pre-registered. Since both hold, the result stands. Thus the hypothesis is supported.",
        StructureKind::PremiseConclusion,
    );
}

#[test]
fn premise_conclusion_it_follows() {
    assert_structure(
        "We know the premises are true. It follows that the conclusion is true.",
        StructureKind::PremiseConclusion,
    );
}

#[test]
fn premise_conclusion_we_can_conclude() {
    assert_structure(
        "The cost is too high. The timeline is unrealistic. We can conclude the project should stop.",
        StructureKind::PremiseConclusion,
    );
}

// --- problem -> solution --------------------------------------------------

#[test]
fn problem_solution_the_problem_the_solution() {
    assert_structure(
        "The problem is that the server crashes under load. The solution is to add a queue.",
        StructureKind::ProblemSolution,
    );
}

#[test]
fn problem_solution_latency_one_solution() {
    assert_structure(
        "Latency is a serious problem during exams. One solution is caching at the edge.",
        StructureKind::ProblemSolution,
    );
}

#[test]
fn problem_solution_students_struggle_to_fix() {
    assert_structure(
        "Students struggle to find the notes they saved. To fix this, the app now builds an index automatically.",
        StructureKind::ProblemSolution,
    );
}

#[test]
fn problem_solution_bottleneck_we_can_solve() {
    assert_structure(
        "The bottleneck is the single database connection. We can solve it by pooling connections.",
        StructureKind::ProblemSolution,
    );
}

// --- concession -> rebuttal -----------------------------------------------

#[test]
fn concession_although_inline() {
    assert_structure(
        "Although the battery is small, the phone lasts two days.",
        StructureKind::ConcessionRebuttal,
    );
}

#[test]
fn concession_although_then_but() {
    assert_structure(
        "Although the plan looked risky at first, the tests passed. But the reviewers still objected.",
        StructureKind::ConcessionRebuttal,
    );
}

#[test]
fn concession_granted_then_however() {
    assert_structure(
        "Granted, the theory is elegant. However, it fails to predict the data.",
        StructureKind::ConcessionRebuttal,
    );
}

#[test]
fn concession_mid_although_then_yet() {
    assert_structure(
        "The design is elegant, although it is expensive. Yet it sells well.",
        StructureKind::ConcessionRebuttal,
    );
}

#[test]
fn concession_despite_inline() {
    assert_structure(
        "Despite the rain, the match continued.",
        StructureKind::ConcessionRebuttal,
    );
}

// --- definition -> example -> claim ---------------------------------------

#[test]
fn definition_example_claim_prime() {
    assert_structure(
        "A prime number is a whole number divisible only by one and itself. For example, seven is prime. This makes primes the building blocks of arithmetic.",
        StructureKind::DefinitionExampleClaim,
    );
}

#[test]
fn definition_example_entropy() {
    assert_structure(
        "Entropy means the number of ways a system can be arranged. For instance, a shuffled deck has higher entropy than a sorted one.",
        StructureKind::DefinitionExampleClaim,
    );
}

#[test]
fn definition_example_resilience() {
    assert_structure(
        "Resilience refers to the capacity to recover quickly. Such as exercise and sleep, the routine builds it.",
        StructureKind::DefinitionExampleClaim,
    );
}

#[test]
fn definition_example_cache() {
    assert_structure(
        "A cache is a small fast store of recent data. E.g. the browser keeps images locally. This speeds up every visit.",
        StructureKind::DefinitionExampleClaim,
    );
}

// --- question -> answer ---------------------------------------------------

#[test]
fn question_answer_why_because() {
    assert_structure(
        "Why do leaves change colour? Because the days get shorter.",
        StructureKind::QuestionAnswer,
    );
}

#[test]
fn question_answer_inflation() {
    assert_structure(
        "What causes inflation? Prices rise faster than wages.",
        StructureKind::QuestionAnswer,
    );
}

#[test]
fn question_answer_vaccine() {
    assert_structure(
        "How does a vaccine work? It trains the immune system to recognise the virus. This protection lasts for months.",
        StructureKind::QuestionAnswer,
    );
}

#[test]
fn question_answer_yes() {
    assert_structure("Is the plan feasible? Yes, it is affordable.", StructureKind::QuestionAnswer);
}

// --- sequence -------------------------------------------------------------

#[test]
fn sequence_first_next_then_finally() {
    assert_structure(
        "First, preheat the oven. Next, mix the flour and sugar. Then, pour the batter into the tin. Finally, bake for forty minutes.",
        StructureKind::Sequence,
    );
}

#[test]
fn sequence_numbered_steps() {
    assert_structure(
        "1. Open the file. 2. Find the section. 3. Save a copy.",
        StructureKind::Sequence,
    );
}

#[test]
fn sequence_first_second_finally() {
    assert_structure(
        "First we plan the trip. Second we book the flights. Finally we pack.",
        StructureKind::Sequence,
    );
}

#[test]
fn sequence_to_begin_with_after_that_at_last() {
    assert_structure(
        "To begin with, gather the sources. After that, read them closely. At last, write the summary.",
        StructureKind::Sequence,
    );
}

// --- list -----------------------------------------------------------------

#[test]
fn list_of_bullets() {
    assert_structure("- apples\n- oranges\n- pears", StructureKind::List);
}

#[test]
fn list_after_a_colon() {
    assert_structure(
        "The kit needs three things: a tarp, a knife, and a rope.",
        StructureKind::List,
    );
}

// --- negatives: plain narrative stays Plain -------------------------------

#[test]
fn plain_narrative_cat() {
    assert_structure(
        "The cat sat on the mat. It was a sunny day. A bird flew past the window.",
        StructureKind::Plain,
    );
}

#[test]
fn plain_narrative_harbour() {
    assert_structure(
        "We walked to the harbour at dawn. The boats were still tied up. Gulls circled above the pier.",
        StructureKind::Plain,
    );
}

#[test]
fn plain_narrative_journal() {
    assert_structure(
        "Maya opened the notebook and wrote the date. She sketched the outline of the experiment. Then she went to lunch.",
        StructureKind::Plain,
    );
}

#[test]
fn plain_narrative_shop() {
    assert_structure(
        "The shop closes at six. The queue usually stretches around the corner.",
        StructureKind::Plain,
    );
}

#[test]
fn plain_narrative_fence() {
    assert_structure(
        "He painted the fence twice. The second coat dried faster.",
        StructureKind::Plain,
    );
}

#[test]
fn plain_narrative_rain() {
    assert_structure(
        "Rain fell all afternoon. The river rose slowly. Nobody was hurt.",
        StructureKind::Plain,
    );
}

#[test]
fn plain_narrative_garden() {
    assert_structure(
        "My grandmother kept a garden behind the house. She grew tomatoes and beans. I helped her water the rows every summer.",
        StructureKind::Plain,
    );
}

#[test]
fn a_single_because_does_not_force_a_causal_chain() {
    assert_structure(
        "She was tired because she had walked home.",
        StructureKind::Plain,
    );
}

// --- roles and flow edges -------------------------------------------------

#[test]
fn roles_read_the_sentences() {
    let d = analyse("Because the cache is cold, every request waits on the disk. That delay leads to a timeout. Therefore the client retries.");
    let roles: Vec<Role> = d.units.iter().map(|u| u.role).collect();
    assert_eq!(roles, vec![Role::Premise, Role::Result, Role::Result]);
}

#[test]
fn causal_flow_edge_points_from_cause_to_effect() {
    let d = analyse("Because the cache is cold, every request waits on the disk. That delay leads to a timeout. Therefore the client retries.");
    let lead = d
        .flows
        .iter()
        .find(|f| f.from == 1 && f.to == 2 && f.kind == FlowKind::Causes)
        .expect("the conclusion follows the delay");
    assert_eq!(lead.verb, "led to");
    assert_eq!(lead.passive, "because of");
    assert!(lead.cue.contains("therefore"));
}

#[test]
fn two_sided_flows_oppose_and_close_together() {
    let d = analyse("On the one hand the plan is cheap. On the other hand it is slow to build. Overall it is worth it.");
    assert!(d
        .flows
        .iter()
        .any(|f| f.from == 1 && f.to == 0 && f.kind == FlowKind::Contrasts));
    assert!(d.flows.iter().any(|f| f.from == 0 && f.to == 2 && f.kind == FlowKind::Causes));
    assert!(d.flows.iter().any(|f| f.from == 1 && f.to == 2 && f.kind == FlowKind::Causes));
}

#[test]
fn blocks_talk_through_the_flow_engine() {
    let d = analyse_units(&[
        "Because the cache is cold.",
        "Every request waits on the disk.",
        "Therefore the page is slow.",
    ]);
    let roles: Vec<Role> = d.units.iter().map(|u| u.role).collect();
    assert_eq!(roles, vec![Role::Premise, Role::Claim, Role::Result]);
    assert!(d
        .flows
        .iter()
        .any(|f| f.from == 0 && f.to == 1 && f.kind == FlowKind::Causes && f.cue == "because"));
    assert!(d
        .flows
        .iter()
        .any(|f| f.from == 1 && f.to == 2 && f.kind == FlowKind::Causes && f.cue == "therefore"));
}

#[test]
fn question_is_answered_by_its_following_block() {
    let d = analyse_units(&["Why do leaves change colour?", "Because the days get shorter."]);
    let roles: Vec<Role> = d.units.iter().map(|u| u.role).collect();
    assert_eq!(roles, vec![Role::Question, Role::Answer]);
    let a = d
        .flows
        .iter()
        .find(|f| f.kind == FlowKind::Answers)
        .expect("answer flows back to the question");
    assert_eq!((a.from, a.to), (1, 0));
}

#[test]
fn example_illustrates_the_previous_block() {
    let d = analyse_units(&["A prime number is a whole number.", "For example, seven is prime."]);
    let e = d
        .flows
        .iter()
        .find(|f| f.kind == FlowKind::Illustrates)
        .expect("the example illustrates the definition");
    assert_eq!((e.from, e.to), (1, 0));
}

#[test]
fn definition_defines_the_earlier_term() {
    let d = analyse_units(&["The cache keeps recent data close.", "A cache means a small fast store."]);
    let e = d
        .flows
        .iter()
        .find(|f| f.kind == FlowKind::Defines)
        .expect("the definition points back at the block using the term");
    assert_eq!((e.from, e.to), (1, 0));
}

#[test]
fn every_structure_reports_confidence_and_roles() {
    let d = analyse("On the one hand the plan is cheap. On the other hand it is slow to build. Overall it is worth it.");
    assert!(d.skeleton.confidence >= 0.85);
    assert_eq!(d.skeleton.roles.len(), 3);
    assert!(d.skeleton.summary.contains("contrast"));
    assert!(d.structures.len() >= 2);
    assert_eq!(d.structures.last().map(|s| s.kind), Some(StructureKind::Plain));
}

// --- block kind comes from the flow engine --------------------------------

#[test]
fn block_kind_inference_reads_flow_cues() {
    assert_eq!(
        infer_kind("On the other hand, the second option is faster.").0,
        BlockKind::Contrast
    );
    assert_eq!(
        infer_kind("In contrast, the old system kept everyone waiting.").0,
        BlockKind::Contrast
    );
    assert_eq!(
        infer_kind("Resilience is the capacity to recover quickly.").0,
        BlockKind::Definition
    );
    assert_eq!(
        infer_kind("A cache refers to a small fast store of data.").0,
        BlockKind::Definition
    );
    assert_eq!(
        infer_kind("Why do leaves change colour?").0,
        BlockKind::Question
    );
    assert_eq!(
        infer_kind("Therefore the client retries the request.").0,
        BlockKind::Claim
    );
    assert_ne!(infer_kind("The ~~old~~ plan is still good.").0, BlockKind::Fleeting);
    assert_eq!(infer_kind("a half idea ~").0, BlockKind::Fleeting);
}
