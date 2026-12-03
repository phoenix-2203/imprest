// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

interface IERC20T {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function approve(address spender, uint256 amount) external returns (bool);
    function balanceOf(address who) external view returns (uint256);
}

/// @title ImprestTeam
/// @notice One team's spending rules (v2: any currency).
///
/// The float is the team's Altana smart wallet, holding USD₮. The owner (admin key) and the agent
/// (session key) both act through it, so every call here comes from `float`; Altana lets the agent
/// call only `mark`, `advance` and `retire` here, plus the Textile FX reactor.
///
/// Each member is paid in the currency they asked for. For anything but USD₮ the float itself buys
/// it on Textile FX (so the exchange sees the float's own dollars when it quotes), inside one
/// atomic batch: `mark(token)` notes the float's balances, the swap runs, then `advance` checks the
/// float gained at least `amount` of the token since the mark and counts the USD₮ it lost since
/// the mark as the cost. Tokens or dollars from before the mark can't be passed off as part of
/// this payment, so the agent can't understate it. Every limit is counted in that measured USD₮:
/// per request, per member per day, the whole team per day, and no new advance while a member has
/// too many not yet closed against proof of spend.
contract ImprestTeam {
    struct Member {
        bool active;
        uint32 open; // advances paid, not yet retired
        uint32 maxOpen;
        uint64 day;
        uint128 perRequestCap; // USD₮ units
        uint128 dailyCap;
        uint128 spentToday;
    }

    struct Advance {
        address member;
        uint64 paidAt;
        uint64 retiredAt;
        address token; // what the member was paid in
        uint128 amount; // in `token` units
        uint128 usdCost; // USD₮ the float spent on it
        uint128 spent; // in `token` units, what the proof supports
        bytes32 memo; // hash of the request (purpose, category)
        bytes32 proof; // hash of the spend proof (a payment tx or a receipt)
    }

    address public immutable float;
    IERC20T public immutable usdt;
    address public immutable reactor; // Textile FX reactor the float swaps on (for reference)

    uint128 public teamDailyCap;
    uint128 public teamSpentToday;
    uint64 public teamDay;

    mapping(address => Member) public members;
    mapping(bytes32 => Advance) public advances;
    mapping(address => bool) public payable_; // currencies members may be paid in (USD₮ always)

    // The float's balances at `mark`, consumed by the next `advance` in the same batch.
    address private markToken;
    uint256 private markUsd;
    uint256 private markOut;

    event MemberSet(address indexed who, uint128 perRequestCap, uint128 dailyCap, uint32 maxOpen);
    event MemberRemoved(address indexed who);
    event TeamDailyCapSet(uint128 cap);
    event CurrencySet(address indexed token, bool allowed);
    event Advanced(bytes32 indexed id, address indexed member, address token, uint128 amount, uint128 usdCost, bytes32 memo);
    event Retired(bytes32 indexed id, address indexed member, uint128 spent, uint128 change, bytes32 proof);

    error NotFloat();
    error NotMember();
    error ZeroAmount();
    error OverRequestCap();
    error OverMemberDailyCap();
    error OverTeamDailyCap();
    error TooManyOpen();
    error DuplicateId();
    error UnknownAdvance();
    error AlreadyRetired();
    error SpentExceedsAdvance();
    error EmptyProof();
    error CurrencyNotAllowed();
    error NoMark();
    error NothingSpent();
    error CostOverMax(uint256 cost, uint256 maxUsd);
    error ShortSwap(uint256 got, uint256 wanted);
    error TransferFailed();

    modifier onlyFloat() {
        if (msg.sender != float) revert NotFloat();
        _;
    }

    constructor(address float_, address usdt_, address reactor_, uint128 teamDailyCap_, address[] memory currencies) {
        float = float_;
        usdt = IERC20T(usdt_);
        reactor = reactor_;
        teamDailyCap = teamDailyCap_;
        emit TeamDailyCapSet(teamDailyCap_);
        for (uint256 i = 0; i < currencies.length; i++) {
            payable_[currencies[i]] = true;
            emit CurrencySet(currencies[i], true);
        }
    }

    // ---------------------------------------------------------------- owner

    function setMember(address who, uint128 perRequestCap, uint128 dailyCap, uint32 maxOpen) external onlyFloat {
        Member storage m = members[who];
        m.active = true;
        m.perRequestCap = perRequestCap;
        m.dailyCap = dailyCap;
        m.maxOpen = maxOpen;
        emit MemberSet(who, perRequestCap, dailyCap, maxOpen);
    }

    /// @notice Stops all future payments to `who`; their open advances can still be retired.
    function removeMember(address who) external onlyFloat {
        members[who].active = false;
        emit MemberRemoved(who);
    }

    function setTeamDailyCap(uint128 cap) external onlyFloat {
        teamDailyCap = cap;
        emit TeamDailyCapSet(cap);
    }

    function setCurrency(address token, bool allowed) external onlyFloat {
        payable_[token] = allowed;
        emit CurrencySet(token, allowed);
    }

    // ---------------------------------------------------------------- agent

    /// @notice Notes the float's USD₮ and `token` balances right before it swaps for a payout.
    function mark(address token) external onlyFloat {
        if (!payable_[token]) revert CurrencyNotAllowed();
        markToken = token;
        markUsd = usdt.balanceOf(float);
        markOut = IERC20T(token).balanceOf(float);
    }

    /// @notice Pays an advance in the member's currency, inside every limit.
    /// @param amount  what the member receives, in `token` units
    /// @param maxUsd  the most USD₮ the swap may have cost (the quote's price plus fees)
    function advance(bytes32 id, address to, address token, uint128 amount, uint128 maxUsd, bytes32 memo)
        external
        onlyFloat
    {
        if (amount == 0) revert ZeroAmount();
        if (advances[id].member != address(0)) revert DuplicateId();
        Member storage m = members[to];
        if (!m.active) revert NotMember();
        if (m.open >= m.maxOpen) revert TooManyOpen();

        uint128 paid;
        uint128 cost;
        if (token == address(usdt)) {
            paid = amount;
            cost = amount;
            _limits(m, cost);
            if (!usdt.transferFrom(float, to, amount)) revert TransferFailed();
        } else {
            if (!payable_[token]) revert CurrencyNotAllowed();
            cost = _swapCost(IERC20T(token), amount, maxUsd);
            paid = amount;
            _limits(m, cost);
            if (!IERC20T(token).transferFrom(float, to, amount)) revert TransferFailed();
        }

        m.open += 1;
        advances[id] = Advance({
            member: to,
            paidAt: uint64(block.timestamp),
            retiredAt: 0,
            token: token,
            amount: paid,
            usdCost: cost,
            spent: 0,
            memo: memo,
            proof: bytes32(0)
        });
        emit Advanced(id, to, token, paid, cost, memo);
    }

    /// @notice Closes an advance against proof of spend. `spent` is in the advance's currency;
    /// the difference is change the member owes back.
    function retire(bytes32 id, uint128 spent, bytes32 proof) external onlyFloat {
        Advance storage a = advances[id];
        if (a.member == address(0)) revert UnknownAdvance();
        if (a.retiredAt != 0) revert AlreadyRetired();
        if (spent > a.amount) revert SpentExceedsAdvance();
        if (proof == bytes32(0)) revert EmptyProof();
        a.retiredAt = uint64(block.timestamp);
        a.spent = spent;
        a.proof = proof;
        members[a.member].open -= 1;
        emit Retired(id, a.member, spent, a.amount - spent, proof);
    }

    // ---------------------------------------------------------------- views

    function remainingToday(address who) external view returns (uint128 memberLeft, uint128 teamLeft) {
        uint64 today = uint64(block.timestamp / 1 days);
        Member memory m = members[who];
        uint128 mSpent = m.day == today ? m.spentToday : 0;
        uint128 tSpent = teamDay == today ? teamSpentToday : 0;
        memberLeft = m.dailyCap > mSpent ? m.dailyCap - mSpent : 0;
        teamLeft = teamDailyCap > tSpent ? teamDailyCap - tSpent : 0;
    }

    // ---------------------------------------------------------------- internals

    /// Counts `cost` (USD₮ actually spent) against every cap, or reverts.
    function _limits(Member storage m, uint128 cost) private {
        if (cost > m.perRequestCap) revert OverRequestCap();
        uint64 today = uint64(block.timestamp / 1 days);
        if (m.day != today) {
            m.day = today;
            m.spentToday = 0;
        }
        if (m.spentToday + cost > m.dailyCap) revert OverMemberDailyCap();
        if (teamDay != today) {
            teamDay = today;
            teamSpentToday = 0;
        }
        if (teamSpentToday + cost > teamDailyCap) revert OverTeamDailyCap();
        m.spentToday += cost;
        teamSpentToday += cost;
    }

    /// What the float's swap since `mark` cost in USD₮, after checking it bought at least `amount`.
    function _swapCost(IERC20T token, uint128 amount, uint128 maxUsd) private returns (uint128) {
        if (markToken != address(token)) revert NoMark();
        uint256 usdNow = usdt.balanceOf(float);
        uint256 outNow = token.balanceOf(float);
        uint256 got = outNow > markOut ? outNow - markOut : 0;
        if (got < amount) revert ShortSwap(got, amount);
        if (usdNow >= markUsd) revert NothingSpent();
        uint256 cost = markUsd - usdNow;
        if (cost > maxUsd) revert CostOverMax(cost, maxUsd);
        markToken = address(0);
        markUsd = 0;
        markOut = 0;
        return uint128(cost);
    }
}
