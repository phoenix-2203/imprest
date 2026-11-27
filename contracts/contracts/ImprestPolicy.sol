// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

interface IERC20Like {
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// @title ImprestPolicy
/// @notice The rules for one business's petty cash float.
///
/// The float is the business's Altana smart wallet. Both the owner (admin key) and the
/// agent (session key) act *through* that wallet, so every call here comes from `float`.
/// Altana decides which functions the agent may call: the agent's session is granted
/// `disburse` and `retire` only, never `setStaff`, `setFloatDailyCap` or `removeStaff`.
/// This contract decides who can be paid and how much:
///   - only staff the owner registered,
///   - within each person's per-request and daily caps,
///   - within a daily cap for the whole float,
///   - and nobody draws again while they hold too many advances not yet retired
///     against a receipt ("retire your imprest").
/// The float approves this contract once for cNGN; the agent never holds token approvals.
contract ImprestPolicy {
    struct Staff {
        bool active;
        uint32 openAdvances; // advances paid but not yet retired
        uint32 maxOpen; // how many unretired advances this person may hold
        uint64 day; // UTC day number of `spentToday`
        uint128 perRequestCap;
        uint128 dailyCap;
        uint128 spentToday;
    }

    struct Advance {
        address staff;
        uint64 issuedAt;
        uint64 retiredAt;
        uint128 amount;
        uint128 spent; // amount the receipt supports; amount - spent is change owed back
        bytes32 memo; // hash of the request text (category, purpose)
        bytes32 receipt; // hash of the receipt evidence
    }

    address public immutable float;
    IERC20Like public immutable token;

    uint128 public floatDailyCap;
    uint128 public floatSpentToday;
    uint64 public floatDay;

    mapping(address => Staff) public staff;
    mapping(bytes32 => Advance) public advances;

    event StaffSet(address indexed who, uint128 perRequestCap, uint128 dailyCap, uint32 maxOpen);
    event StaffRemoved(address indexed who);
    event FloatDailyCapSet(uint128 cap);
    event Disbursed(bytes32 indexed id, address indexed staff, uint128 amount, bytes32 memo);
    event Retired(bytes32 indexed id, address indexed staff, uint128 spent, uint128 change, bytes32 receipt);

    error NotFloat();
    error NotStaff();
    error ZeroAmount();
    error OverRequestCap();
    error OverStaffDailyCap();
    error OverFloatDailyCap();
    error TooManyOpenAdvances();
    error DuplicateId();
    error UnknownAdvance();
    error AlreadyRetired();
    error SpentExceedsAdvance();
    error EmptyReceipt();
    error TransferFailed();

    modifier onlyFloat() {
        if (msg.sender != float) revert NotFloat();
        _;
    }

    constructor(address float_, address token_, uint128 floatDailyCap_) {
        float = float_;
        token = IERC20Like(token_);
        floatDailyCap = floatDailyCap_;
        emit FloatDailyCapSet(floatDailyCap_);
    }

    // ---------------------------------------------------------------- owner

    function setStaff(address who, uint128 perRequestCap, uint128 dailyCap, uint32 maxOpen) external onlyFloat {
        Staff storage s = staff[who];
        s.active = true;
        s.perRequestCap = perRequestCap;
        s.dailyCap = dailyCap;
        s.maxOpen = maxOpen;
        emit StaffSet(who, perRequestCap, dailyCap, maxOpen);
    }

    /// @notice Stops all future payments to `who`. Their open advances can still be retired.
    function removeStaff(address who) external onlyFloat {
        staff[who].active = false;
        emit StaffRemoved(who);
    }

    function setFloatDailyCap(uint128 cap) external onlyFloat {
        floatDailyCap = cap;
        emit FloatDailyCapSet(cap);
    }

    // ---------------------------------------------------------------- agent

    /// @notice Pays an advance to a registered staff member, inside every limit.
    /// @param id   unique id of the request (the agent derives it from its request record)
    /// @param memo hash of the request text, so the purpose is fixed at payment time
    function disburse(bytes32 id, address to, uint128 amount, bytes32 memo) external onlyFloat {
        if (amount == 0) revert ZeroAmount();
        if (advances[id].staff != address(0)) revert DuplicateId();

        Staff storage s = staff[to];
        if (!s.active) revert NotStaff();
        if (amount > s.perRequestCap) revert OverRequestCap();
        if (s.openAdvances >= s.maxOpen) revert TooManyOpenAdvances();

        uint64 today = uint64(block.timestamp / 1 days);
        if (s.day != today) {
            s.day = today;
            s.spentToday = 0;
        }
        if (s.spentToday + amount > s.dailyCap) revert OverStaffDailyCap();

        if (floatDay != today) {
            floatDay = today;
            floatSpentToday = 0;
        }
        if (floatSpentToday + amount > floatDailyCap) revert OverFloatDailyCap();

        s.spentToday += amount;
        s.openAdvances += 1;
        floatSpentToday += amount;
        advances[id] = Advance({
            staff: to,
            issuedAt: uint64(block.timestamp),
            retiredAt: 0,
            amount: amount,
            spent: 0,
            memo: memo,
            receipt: bytes32(0)
        });

        emit Disbursed(id, to, amount, memo);
        if (!token.transferFrom(float, to, amount)) revert TransferFailed();
    }

    /// @notice Closes an advance against its receipt. `spent` is what the receipt supports;
    /// any difference is change the staff member owes back (settled in cNGN to the float).
    function retire(bytes32 id, uint128 spent, bytes32 receipt) external onlyFloat {
        Advance storage a = advances[id];
        if (a.staff == address(0)) revert UnknownAdvance();
        if (a.retiredAt != 0) revert AlreadyRetired();
        if (spent > a.amount) revert SpentExceedsAdvance();
        if (receipt == bytes32(0)) revert EmptyReceipt();

        a.retiredAt = uint64(block.timestamp);
        a.spent = spent;
        a.receipt = receipt;
        staff[a.staff].openAdvances -= 1;

        emit Retired(id, a.staff, spent, a.amount - spent, receipt);
    }

    // ---------------------------------------------------------------- views

    function remainingToday(address who) external view returns (uint128 staffLeft, uint128 floatLeft) {
        uint64 today = uint64(block.timestamp / 1 days);
        Staff memory s = staff[who];
        uint128 sSpent = s.day == today ? s.spentToday : 0;
        uint128 fSpent = floatDay == today ? floatSpentToday : 0;
        staffLeft = s.dailyCap > sSpent ? s.dailyCap - sSpent : 0;
        floatLeft = floatDailyCap > fSpent ? floatDailyCap - fSpent : 0;
    }
}
